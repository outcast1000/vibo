// The rolling waveform a live stream (internet radio) shows in the seek bar:
// the last two minutes heard, newest at the right edge. A station has no
// length to lay a waveform out against and no song to cache one for, so this
// is a trace of what just played, read from the engine's waveform capture
// (`src-tauri/src/mpv_engine/wave_capture.rs`) — the same per-second loudness
// a streamed song's waveform is built from, which the engine measures anyway.
//
// It redraws once a second, when a new second has been heard: a discrete
// update, not an animation (frontend.md → "New motion must be cheap"). It is
// never cached or shared — a station is not a song.
//
// Held in an external store, like the playback position, so a new second
// re-renders the two seek bars and not the whole app.

import { invoke } from "@tauri-apps/api/core";
import { useSyncExternalStore } from "react";
import { shapePeaksAgainst } from "./providers";
import type { WaveformPeaks } from "./types";

/** How much of the stream the trace shows, in seconds (owner decision,
 *  2026-12-19). */
export const LIVE_WAVEFORM_SECS = 120;

/** How often the engine is asked for the seconds heard since. */
export const LIVE_WAVEFORM_POLL_MS = 1000;

/** What `engine_wave_recent` answers: the newest whole seconds before the
 *  decode head, oldest first (`null` where nothing was heard), and the head. */
export interface EngineWaveRecent {
  rms: (number | null)[];
  headSecs: number;
}

export function readEngineWaveRecent(trackKey: string, seconds: number): Promise<EngineWaveRecent | null> {
  return invoke<EngineWaveRecent | null>("engine_wave_recent", { trackKey, seconds });
}

/** The loudest second in `rms`, or `previous` when that is louder. */
export function loudestSecond(rms: readonly (number | null)[], previous: number): number {
  let loudest = previous;
  for (const v of rms) if (v !== null && v > loudest) loudest = v;
  return loudest;
}

/**
 * The bars for a window of `windowSecs`: the newest seconds right-aligned,
 * the part not heard yet `null` on the left (drawn as a flat stub), shaped
 * against `loudest` — the loudest second heard on the station, so the bars
 * don't all grow when a loud second scrolls out of the window.
 */
export function liveWindowPeaks(rms: readonly (number | null)[], windowSecs: number, loudest: number): WaveformPeaks {
  const tail = rms.slice(-windowSecs);
  const unheard: WaveformPeaks = new Array(Math.max(0, windowSecs - tail.length)).fill(null);
  return unheard.concat(shapePeaksAgainst(tail, loudest));
}

// --- the store ---------------------------------------------------------------

type Listener = () => void;

let peaks: WaveformPeaks | null = null;
/** The station the trace belongs to, the loudest second heard on it, and what
 *  was last drawn (head second + seconds known), so a poll that found nothing
 *  new publishes nothing. */
let followed: { key: string; loudest: number; drawn: string } | null = null;
const listeners = new Set<Listener>();

function publish(next: WaveformPeaks | null): void {
  peaks = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: Listener): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function getPeaks(): WaveformPeaks | null {
  return peaks;
}

/** The rolling waveform's bars, or null before the first second is heard. */
export function useLiveWaveform(): WaveformPeaks | null {
  return useSyncExternalStore(subscribe, getPeaks);
}

/**
 * Point the trace at `trackKey` (the live station playing), or at nothing.
 * Another station clears it; the same one keeps it, so a pause holds the
 * trace on screen and the reconnect carries on from it.
 */
export function setLiveWaveformStation(trackKey: string | null): void {
  if (followed?.key === trackKey) return;
  followed = trackKey ? { key: trackKey, loudest: 0, drawn: "" } : null;
  if (peaks !== null) publish(null);
}

/**
 * Ask the engine for `trackKey`'s newest seconds now and then every
 * `LIVE_WAVEFORM_POLL_MS`, publishing the window when a new second has been
 * heard. Skips a tick while the window is hidden (nothing can see it, and the
 * next visible tick reads the whole window anyway). Returns the stop.
 */
export function followLiveWaveform(
  trackKey: string,
  read: (key: string, seconds: number) => Promise<EngineWaveRecent | null> = readEngineWaveRecent,
): () => void {
  setLiveWaveformStation(trackKey);
  let stopped = false;
  let inFlight = false;
  const tick = () => {
    if (stopped || inFlight || document.hidden) return;
    inFlight = true;
    read(trackKey, LIVE_WAVEFORM_SECS)
      .then((recent) => {
        if (stopped || !recent || followed?.key !== trackKey) return;
        const drawn = `${Math.floor(recent.headSecs)}:${recent.rms.length}`;
        if (drawn === followed.drawn) return;
        followed.loudest = loudestSecond(recent.rms, followed.loudest);
        followed.drawn = drawn;
        publish(liveWindowPeaks(recent.rms, LIVE_WAVEFORM_SECS, followed.loudest));
      })
      .catch((e) => console.error("Failed to read the live stream's waveform:", e))
      .finally(() => { inFlight = false; });
  };
  tick();
  const id = window.setInterval(tick, LIVE_WAVEFORM_POLL_MS);
  return () => {
    stopped = true;
    window.clearInterval(id);
  };
}
