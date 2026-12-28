// The songs heard on a live station since tuning in — what its seek bar shows
// once the station has named one (components/StationTimeline.tsx). Until then
// the bar keeps the rolling waveform (waveform/liveWaveform.ts).
//
// The timeline runs on *heard* seconds, not on the clock: it advances with the
// engine's playback position, so a pause, a stall, a reconnect or a sleeping
// computer adds nothing. Wall-clock time is kept only to say when a song
// started.
//
// Held in an external store, like the playback position, and published once a
// second, so a new second re-renders the two seek bars and not the whole app —
// a discrete update, not an animation. Never persisted: each tune-in starts an
// empty timeline (owner decision, 2026-12-28).

import { useSyncExternalStore } from "react";
import { getPlaybackPosition, subscribePlaybackPosition } from "../playback/positionStore";
import { parseStreamSong, type StreamSong } from "./liveStream";

/** How much listening the bar covers, in seconds (owner decision, 2026-12-28). */
export const TIMELINE_SECS = 15 * 60;

/** A station's first title that arrives within this many heard seconds names
 *  what was playing since tuning in; a later one leaves the time before blank. */
export const FIRST_TITLE_GRACE_SECS = 30;

/** A bigger jump between two position reports is not listening: a stream whose
 *  clock starts somewhere else, or rebased itself. */
const MAX_POSITION_STEP_SECS = 60;

/** A title replaced this soon was a flicker between two songs, not an entry. */
const MIN_ENTRY_SECS = 1;

/** One title the station sent, on the heard-seconds axis. */
export interface TimelineEntry {
  id: number;
  /** The stream title as shown. */
  text: string;
  /** The song it names, or null for a show name or a jingle. */
  song: StreamSong | null;
  /** When it started, wall clock (ms). */
  startedAt: number;
  /** Heard seconds since tuning in. The last entry's `to` is always "now". */
  from: number;
  to: number;
}

export interface StationTimeline {
  /** Seconds heard since tuning in: the bar's right edge. */
  heard: number;
  entries: readonly TimelineEntry[];
  /** When the user tuned in, wall clock (ms). */
  tunedInAt: number;
  nextId: number;
}

/** Ids count up from the tune-in time, so a block hovered on one station can
 *  never be mistaken for one of the next station's. */
export function openTimeline(now: number): StationTimeline {
  return { heard: 0, entries: [], tunedInAt: now, nextId: now };
}

/** `secs` more heard: the current entry grows, and what slid off is dropped. */
export function hearSeconds(t: StationTimeline, secs: number): StationTimeline {
  if (!(secs > 0)) return t;
  const heard = t.heard + secs;
  const last = t.entries.length - 1;
  const entries = t.entries
    .map((e, i) => (i === last ? { ...e, to: heard } : e))
    .filter((e, i) => i === last || e.to > heard - TIMELINE_SECS);
  return { ...t, heard, entries };
}

/** What the station says is on the air now. The title already showing continues
 *  its entry, which is how a pause or a reconnect keeps one song one block. */
export function hearTitle(t: StationTimeline, text: string, stationName: string | null, now: number): StationTimeline {
  const current = t.entries[t.entries.length - 1];
  if (current?.text === text) return t;
  const kept = current && current.to - current.from < MIN_ENTRY_SECS ? t.entries.slice(0, -1) : t.entries;
  // Back to the song before the flicker: it never stopped.
  const before = kept[kept.length - 1];
  if (before && kept !== t.entries && before.text === text) {
    return { ...t, entries: [...kept.slice(0, -1), { ...before, to: t.heard }] };
  }
  const sinceTuningIn = kept.length === 0 && t.heard <= FIRST_TITLE_GRACE_SECS;
  const entry: TimelineEntry = {
    id: t.nextId,
    text,
    song: parseStreamSong(text, stationName),
    startedAt: sinceTuningIn ? t.tunedInAt : now,
    from: sinceTuningIn ? 0 : t.heard,
    to: t.heard,
  };
  return { ...t, entries: [...kept, entry], nextId: t.nextId + 1 };
}

/** Seconds listened between two position reports of the same station. A new
 *  connection starts its position over, so going back adds nothing. */
export function heardBetween(previous: number, position: number): number {
  const step = position - previous;
  return step > 0 && step <= MAX_POSITION_STEP_SECS ? step : 0;
}

/** Where an entry sits in the bar, as fractions of its width (0 = left edge,
 *  1 = now). The part that slid off the left is cut, so its label stays put. */
export function entrySpan(entry: TimelineEntry, heard: number): { left: number; width: number } {
  const start = heard - TIMELINE_SECS;
  const left = Math.max(0, (entry.from - start) / TIMELINE_SECS);
  const right = Math.min(1, (entry.to - start) / TIMELINE_SECS);
  return { left, width: Math.max(0, right - left) };
}

// --- the store ---------------------------------------------------------------

type Listener = () => void;

let live: { name: string | null; timeline: StationTimeline } | null = null;
let published: StationTimeline | null = null;
const listeners = new Set<Listener>();

function publish(): void {
  const next = live?.timeline ?? null;
  if (next === published) return;
  published = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: Listener): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

const getPublished = () => published;

/** The playing station's timeline, or null when no station plays. */
export function useStationTimeline(): StationTimeline | null {
  return useSyncExternalStore(subscribe, getPublished);
}

/** Tune in: an empty timeline that grows while the station is heard. Returns
 *  the stop, which clears it — a pause doesn't stop it, another entry does. */
export function followStation(stationName: string | null): () => void {
  const mine = { name: stationName, timeline: openTimeline(Date.now()) };
  live = mine;
  publish();
  let last = getPlaybackPosition();
  const unsubscribe = subscribePlaybackPosition(() => {
    const position = getPlaybackPosition();
    mine.timeline = hearSeconds(mine.timeline, heardBetween(last, position));
    last = position;
    // Nobody sees a hidden window; becoming visible publishes what it missed.
    if (live !== mine || document.hidden) return;
    if (Math.floor(mine.timeline.heard) !== Math.floor(published?.heard ?? -1)) publish();
  });
  const onVisible = () => { if (live === mine && !document.hidden) publish(); };
  document.addEventListener("visibilitychange", onVisible);
  return () => {
    unsubscribe();
    document.removeEventListener("visibilitychange", onVisible);
    if (live !== mine) return;
    live = null;
    publish();
  };
}

/** The followed station's title changed. Ignored when none is followed. */
export function setStationTitle(text: string): void {
  if (!live) return;
  live.timeline = hearTitle(live.timeline, text, live.name, Date.now());
  publish();
}
