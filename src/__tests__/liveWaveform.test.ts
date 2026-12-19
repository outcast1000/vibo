import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, act } from "@testing-library/react";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

import {
  LIVE_WAVEFORM_POLL_MS,
  LIVE_WAVEFORM_SECS,
  followLiveWaveform,
  liveWindowPeaks,
  loudestSecond,
  setLiveWaveformStation,
  useLiveWaveform,
  type EngineWaveRecent,
} from "../waveform/liveWaveform";
import { shapePeaks } from "../waveform/providers";

describe("liveWindowPeaks", () => {
  it("right-aligns what was heard and leaves the rest unheard on the left", () => {
    const peaks = liveWindowPeaks([0.5, 0.25], 5, 0.5);
    expect(peaks.slice(0, 3)).toEqual([null, null, null]);
    expect(peaks.slice(3)).toEqual(shapePeaks([0.5, 0.25]));
  });

  it("keeps only the newest seconds of a longer read", () => {
    const peaks = liveWindowPeaks([0.1, 0.2, 0.5, 0.5], 2, 0.5);
    expect(peaks).toEqual(shapePeaks([0.5, 0.5]));
  });

  it("scales against the station's loudest second, not the window's", () => {
    // The window's own loudest second is 0.25, but 0.5 was heard earlier:
    // its bars stay at half height instead of growing to full.
    const [bar] = liveWindowPeaks([0.25], 1, 0.5);
    expect(bar).toBeLessThan(shapePeaks([0.25])[0] as number);
    expect(loudestSecond([0.1, null, 0.3], 0.2)).toBe(0.3);
    expect(loudestSecond([0.1], 0.2)).toBe(0.2);
  });
});

describe("followLiveWaveform", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    setLiveWaveformStation(null);
  });
  afterEach(() => {
    setLiveWaveformStation(null);
    vi.useRealTimers();
  });

  const recent = (rms: (number | null)[], headSecs: number): EngineWaveRecent => ({ rms, headSecs });

  it("publishes the window once a second has been heard, and only when a new one has", async () => {
    const reads = [recent([0.5], 1.4), recent([0.5], 1.9), recent([0.5, 0.25], 2.2)];
    const read = vi.fn(async () => reads.shift() ?? null);
    const { result } = renderHook(() => useLiveWaveform());
    expect(result.current).toBeNull();

    const stop = followLiveWaveform("q:radio", read);
    await act(async () => { await Promise.resolve(); });
    expect(read).toHaveBeenCalledWith("q:radio", LIVE_WAVEFORM_SECS);
    const first = result.current;
    expect(first).toHaveLength(LIVE_WAVEFORM_SECS);
    expect(first?.at(-1)).toBe(shapePeaks([0.5])[0]);

    // Same head second, same seconds known: nothing new to draw.
    await act(async () => { vi.advanceTimersByTime(LIVE_WAVEFORM_POLL_MS); await Promise.resolve(); });
    expect(result.current).toBe(first);

    await act(async () => { vi.advanceTimersByTime(LIVE_WAVEFORM_POLL_MS); await Promise.resolve(); });
    expect(result.current).not.toBe(first);
    expect(result.current?.slice(-2)).toEqual(shapePeaks([0.5, 0.25]));
    stop();
  });

  it("keeps the trace through a pause, and clears it for another station", async () => {
    const read = vi.fn(async () => recent([0.5], 1.2));
    const { result } = renderHook(() => useLiveWaveform());
    const stop = followLiveWaveform("q:radio", read);
    await act(async () => { await Promise.resolve(); });
    stop();
    // Paused: the same station is still current, the trace stays.
    act(() => setLiveWaveformStation("q:radio"));
    expect(result.current).not.toBeNull();
    act(() => setLiveWaveformStation("q:other"));
    expect(result.current).toBeNull();
  });

  it("stops asking once stopped, and drops an answer that lands after", async () => {
    let answer: (v: EngineWaveRecent) => void = () => {};
    const read = vi.fn(() => new Promise<EngineWaveRecent>((resolve) => { answer = resolve; }));
    const { result } = renderHook(() => useLiveWaveform());
    const stop = followLiveWaveform("q:radio", read);
    stop();
    await act(async () => { answer(recent([0.5], 1.1)); await Promise.resolve(); });
    expect(result.current).toBeNull();
    vi.advanceTimersByTime(LIVE_WAVEFORM_POLL_MS * 3);
    expect(read).toHaveBeenCalledTimes(1);
  });
});
