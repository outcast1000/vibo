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
import { streamSong, type StreamSong } from "./liveStream";
import { subscribeStreamVerdicts } from "./streamVerdicts";

/** The bar's scale: a block is as wide as the time it was heard, at this many
 *  pixels a second, in every bar — so a wider bar shows more of the past, not
 *  wider songs (issue #177). 40 px a minute keeps the old look on a ~600 px
 *  bar, which used to cover 15 minutes whatever its width. */
export const TIMELINE_PX_PER_SEC = 40 / 60;

/** How long an entry is kept after it ended, in heard seconds, for the
 *  "earlier" menu (owner decision, 2026-12-29). */
export const KEEP_SECS = 3 * 60 * 60;

/** The most entries kept, the one on the air included. */
export const KEEP_ENTRIES = 100;

/** How many heard seconds without a title still belong to the title that ends
 *  them: the first one names what was playing since tuning in, and the same one
 *  coming back never left. A longer silence stays blank. */
export const TITLE_GRACE_SECS = 30;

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
  /** Heard seconds since tuning in. The entry on the air ends at "now". */
  from: number;
  to: number;
}

export interface StationTimeline {
  /** Seconds heard since tuning in: the bar's right edge. */
  heard: number;
  entries: readonly TimelineEntry[];
  /** Whether the last entry is on the air now, and so growing. */
  onAir: boolean;
  /** When the first sound was heard, wall clock (ms); null before it. Kept
   *  apart from `heard`, which leaves out pauses. */
  heardSince: number | null;
  nextId: number;
}

/** Ids count up from the tune-in time, so a block hovered on one station can
 *  never be mistaken for one of the next station's. */
export function openTimeline(now: number): StationTimeline {
  return { heard: 0, entries: [], onAir: false, heardSince: null, nextId: now };
}

/** `secs` more heard: the entry on the air grows, and what is older than
 *  `KEEP_SECS` — or past the newest `KEEP_ENTRIES` — is dropped (the last is
 *  kept: its title may come back). */
export function hearSeconds(t: StationTimeline, secs: number, now: number): StationTimeline {
  if (!(secs > 0)) return t;
  const heard = t.heard + secs;
  const last = t.entries.length - 1;
  const entries = t.entries
    .map((e, i) => (i === last && t.onAir ? { ...e, to: heard } : e))
    .filter((e, i) => i === last || e.to > heard - KEEP_SECS)
    .slice(-KEEP_ENTRIES);
  return { ...t, heard, entries, heardSince: t.heardSince ?? now - secs * 1000 };
}

/** The station names nothing now: an ad break, talk, or a connection that
 *  hasn't said yet. The entry stops growing until a title arrives. */
export function withdrawTitle(t: StationTimeline): StationTimeline {
  return t.onAir ? { ...t, onAir: false } : t;
}

/** What the station says is on the air now. The title already showing continues
 *  its entry, and so does one that comes back after a short silence — which is
 *  how a pause or a reconnect keeps one song one block. */
export function hearTitle(t: StationTimeline, text: string, stationName: string | null, now: number): StationTimeline {
  const resume = (entries: readonly TimelineEntry[]): StationTimeline => ({
    ...t, onAir: true, entries: entries.map((e, i) => (i === entries.length - 1 ? { ...e, to: t.heard } : e)),
  });
  const continues = (e: TimelineEntry | undefined) => e?.text === text && t.heard - e.to <= TITLE_GRACE_SECS;
  const last = t.entries[t.entries.length - 1];
  if (continues(last)) return t.onAir ? t : resume(t.entries);
  const kept = last && last.to - last.from < MIN_ENTRY_SECS ? t.entries.slice(0, -1) : t.entries;
  // Back to the song before the flicker: it never stopped.
  if (kept !== t.entries && continues(kept[kept.length - 1])) return resume(kept);
  const sinceTuningIn = kept.length === 0 && t.heard <= TITLE_GRACE_SECS;
  const entry: TimelineEntry = {
    id: t.nextId,
    text,
    song: streamSong(text, stationName),
    startedAt: sinceTuningIn ? t.heardSince ?? now : now,
    from: sinceTuningIn ? 0 : t.heard,
    to: t.heard,
  };
  return { ...t, onAir: true, entries: [...kept, entry], nextId: t.nextId + 1 };
}

/** Each entry's song read again: a plugin answered for a title after it
 *  arrived ("not a song", say). The same object when nothing changed. */
export function rereadSongs(t: StationTimeline, songOf: (text: string) => StreamSong | null): StationTimeline {
  let changed = false;
  const entries = t.entries.map((e) => {
    const song = songOf(e.text);
    const same = song === e.song || (song && e.song && song.artistName === e.song.artistName && song.title === e.song.title);
    if (same) return e;
    changed = true;
    return { ...e, song };
  });
  return changed ? { ...t, entries } : t;
}

/** Seconds listened between two position reports of the same station. A new
 *  connection starts its position over, so going back adds nothing. */
export function heardBetween(previous: number, position: number): number {
  const step = position - previous;
  return step > 0 && step <= MAX_POSITION_STEP_SECS ? step : 0;
}

/** Where an entry sits, in pixels: from "now" (the right edge) to its right
 *  end, and its width. Never cut — a block keeps its width as it slides off the
 *  left, and the bar clips it. */
export function entrySpan(entry: TimelineEntry, heard: number): { right: number; width: number } {
  return {
    right: (heard - entry.to) * TIMELINE_PX_PER_SEC,
    width: Math.max(0, entry.to - entry.from) * TIMELINE_PX_PER_SEC,
  };
}

/** A block on the bar: its entry, where it sits, and how much of it, from its
 *  left end, is out of sight — where its label starts. */
export interface PlacedEntry {
  entry: TimelineEntry;
  right: number;
  width: number;
  hidden: number;
}

export interface TimelineLayout {
  /** The blocks still (partly) in sight, oldest first. */
  blocks: PlacedEntry[];
  /** The entries that left the bar, newest first: the "earlier" menu. */
  earlier: TimelineEntry[];
  /** The width the blocks have: the bar's, less the chip's when it shows. */
  room: number;
}

/**
 * Lay the timeline out on a bar `barPx` wide. An entry wholly past the left
 * edge leaves the bar for the "earlier" chip, which then takes `chipPx` from
 * the bar's left end — so an entry wholly under the chip goes too, and the
 * label of one half under it starts where the chip ends. The entry on the air
 * never leaves.
 */
export function layoutTimeline(t: StationTimeline, barPx: number, chipPx: number): TimelineLayout {
  const current = t.onAir ? t.entries[t.entries.length - 1] : undefined;
  const spans = t.entries.map((entry) => ({ entry, ...entrySpan(entry, t.heard) }));
  const gone = (room: number) => spans.filter((s) => s.entry !== current && s.right >= room);
  const room = gone(barPx).length > 0 ? Math.max(0, barPx - chipPx) : barPx;
  const blocks: PlacedEntry[] = [];
  const earlier: TimelineEntry[] = [];
  for (const s of spans) {
    if (s.entry !== current && s.right >= room) earlier.unshift(s.entry);
    else blocks.push({ ...s, hidden: Math.min(s.width, Math.max(0, s.right + s.width - room)) });
  }
  return { blocks, earlier, room };
}

// --- the store ---------------------------------------------------------------

type Listener = () => void;

let live: { timeline: StationTimeline; stationName: string | null } | null = null;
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
export function followStation(): () => void {
  const mine: { timeline: StationTimeline; stationName: string | null } = { timeline: openTimeline(Date.now()), stationName: null };
  live = mine;
  publish();
  let last = getPlaybackPosition();
  const unsubscribe = subscribePlaybackPosition(() => {
    const position = getPlaybackPosition();
    mine.timeline = hearSeconds(mine.timeline, heardBetween(last, position), Date.now());
    last = position;
    // Nobody sees a hidden window; becoming visible publishes what it missed.
    if (live !== mine || document.hidden) return;
    if (Math.floor(mine.timeline.heard) !== Math.floor(published?.heard ?? -1)) publish();
  });
  const onVisible = () => { if (live === mine && !document.hidden) publish(); };
  document.addEventListener("visibilitychange", onVisible);
  // A plugin's answer on a title (`api.playback.setStreamSong`) lands after
  // the title did: its blocks turn into songs, or stop being songs.
  const unsubscribeVerdicts = subscribeStreamVerdicts(() => {
    if (live !== mine) return;
    mine.timeline = rereadSongs(mine.timeline, (text) => streamSong(text, mine.stationName));
    publish();
  });
  return () => {
    unsubscribe();
    unsubscribeVerdicts();
    document.removeEventListener("visibilitychange", onVisible);
    if (live !== mine) return;
    live = null;
    publish();
  };
}

/** What the followed station says is on the air, null while it says nothing.
 *  Ignored when none is followed. */
export function setStationTitle(text: string | null, stationName: string | null): void {
  if (!live) return;
  live.stationName = stationName;
  live.timeline = text ? hearTitle(live.timeline, text, stationName, Date.now()) : withdrawTitle(live.timeline);
  publish();
}
