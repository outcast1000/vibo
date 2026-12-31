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
// a discrete update, not an animation. Never persisted: each tune-in starts a
// new timeline.
//
// What the station played *before* tuning in comes from a plugin that knows
// (`api.playback.onStationHistory`; owner decision, 2026-12-31 — the bar was
// all but empty for its first minutes). It sits left of second 0 on the same
// axis, placed by the clock, and is never counted as heard.

import { useSyncExternalStore } from "react";
import { getPlaybackPosition, subscribePlaybackPosition } from "../playback/positionStore";
import { foldKeySegment, trackLikeKey } from "../likeKeys";
import type { StationPlay } from "../types/plugin";
import { streamSong, type StreamSong } from "./liveStream";
import { coerceStreamVerdict, streamVerdictFor, subscribeStreamVerdicts, type StreamVerdict } from "./streamVerdicts";

/** The bar's scale: a block is as wide as the time it was heard, at this many
 *  pixels a second, in every bar — so a wider bar shows more of the past, not
 *  wider songs (issue #177). At 80 px a minute a 600 px bar shows 7.5 minutes
 *  and a 1200 px one 15. */
export const TIMELINE_PX_PER_SEC = 80 / 60;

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

/** How far before tuning in the timeline reaches: more than the widest bar
 *  shows, the rest behind the "earlier" chip. */
export const PAST_SECS = 60 * 60;

/** The longest a title from before tuning in is drawn. Its end is only known
 *  from the next one's start, so a hole in the history (a break the station
 *  didn't name, a missed check) must not become a 40-minute song. */
export const PAST_ENTRY_MAX_SECS = 10 * 60;

/** How long ago the song that was on when tuning in may have started: longer
 *  than a title is drawn, since a symphony or a DJ set with nothing after it is
 *  still on. Older than this it is an earlier play of the same song. */
export const JOIN_MAX_SECS = 30 * 60;

/** How far a listener's stream runs behind the station (server and player
 *  buffers): a title that started this shortly before tuning in may not have
 *  reached them yet. */
export const STREAM_LAG_SECS = 30;

/** One title the station sent, on the heard-seconds axis. */
export interface TimelineEntry {
  id: number;
  /** The stream title as shown. */
  text: string;
  /** The song it names, or null for a show name or a jingle. */
  song: StreamSong | null;
  /** When it started, wall clock (ms). */
  startedAt: number;
  /** Heard seconds since tuning in; below 0, clock seconds before it. The
   *  entry on the air ends at "now". */
  from: number;
  to: number;
}

/** A title from before tuning in, as a plugin gave it. */
export interface PastPlay {
  id: number;
  text: string;
  song: StreamSong | null;
  startedAt: number;
}

export interface StationTimeline {
  /** What played before tuning in, oldest first. Placed by `shownEntries`. */
  past: readonly PastPlay[];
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
  return { past: [], heard: 0, entries: [], onAir: false, heardSince: null, nextId: now };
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
export function rereadSongs(t: StationTimeline, songOf: (text: string) => StreamSong | null, verdictOf: VerdictOf = noVerdict): StationTimeline {
  let changed = false;
  const reread = <T extends Named>(e: T, song: StreamSong | null): T => {
    const same = song === e.song || (song && e.song && song.artistName === e.song.artistName && song.title === e.song.title);
    if (same) return e;
    changed = true;
    return { ...e, song };
  };
  const entries = t.entries.map((e) => reread(e, songOf(e.text)));
  // The past came with the plugin's own reading: only a verdict replaces it,
  // never the host's guess.
  const past = t.past.map((p) => {
    const verdict = verdictOf(p.text);
    return verdict === undefined ? p : reread(p, verdict);
  });
  return changed ? { ...t, entries, past } : t;
}

/** A plugin's answer for a title, undefined when none gave one. */
type VerdictOf = (text: string) => StreamVerdict | undefined;
const noVerdict: VerdictOf = () => undefined;

/** What a plugin says the station played, cleaned: in time order, one entry per
 *  title in a row (a song again much later is another play), malformed ones
 *  dropped. */
export function takeHistory(t: StationTimeline, plays: unknown, verdictOf: VerdictOf = noVerdict): StationTimeline {
  if (!Array.isArray(plays)) return t;
  const clean: Omit<PastPlay, "id">[] = [];
  for (const play of plays as Array<Partial<StationPlay> | null>) {
    const song = coerceStreamVerdict(play?.song ?? null);
    const startedAt = play?.startedAt;
    if (song === undefined || typeof startedAt !== "number" || !Number.isFinite(startedAt)) continue;
    const given = typeof play?.text === "string" ? play.text.replace(/\s+/g, " ").trim().slice(0, 300) : "";
    const text = given || (song ? `${song.artistName} - ${song.title}` : "");
    const verdict = verdictOf(text);
    if (text) clean.push({ text, song: verdict === undefined ? song : verdict, startedAt });
  }
  clean.sort((a, b) => a.startedAt - b.startedAt);
  const past = clean
    .filter((p, i) => {
      const before = clean[i - 1];
      return !before || !sameTitle(before, p) || (!!p.song && p.startedAt - before.startedAt > PAST_ENTRY_MAX_SECS * 1000);
    })
    .slice(-KEEP_ENTRIES)
    .map((p, i) => ({ ...p, id: t.nextId + i }));
  return { ...t, past, nextId: t.nextId + past.length };
}

type Named = Pick<TimelineEntry, "text" | "song">;

function sameTitle(a: Named, b: Named): boolean {
  if (a.song && b.song && trackLikeKey(a.song.title, a.song.artistName) === trackLikeKey(b.song.title, b.song.artistName)) return true;
  return foldKeySegment(a.text) === foldKeySegment(b.text);
}

/**
 * Every entry to draw: what played before tuning in, then what was heard. The
 * title that was on when tuning in is one block, reaching back to where it
 * started. Nothing from before shows until the first sound, which is what
 * places it.
 */
export function shownEntries(t: StationTimeline): readonly TimelineEntry[] {
  const { heardSince } = t;
  if (t.past.length === 0 || heardSince === null) return t.entries;
  const at = (p: PastPlay) => (p.startedAt - heardSince) / 1000;
  const plays = t.past.filter((p) => at(p) < 0);
  let heard = t.entries;
  let end = 0;
  const first = heard[0];
  // A show's name can be on for hours; a "song" that long is an old play of it.
  const wasOn = (p: PastPlay | undefined) =>
    !!p && first?.from === 0 && sameTitle(first, p) && (!first.song || at(p) >= -JOIN_MAX_SECS);
  // The listener is still hearing the title before the newest one, which gets
  // its own block when it reaches them.
  const newest = plays[plays.length - 1];
  if (newest && !wasOn(newest) && at(newest) >= -STREAM_LAG_SECS && wasOn(plays[plays.length - 2])) plays.pop();
  const latest = plays[plays.length - 1];
  if (latest && wasOn(latest)) {
    plays.pop();
    end = Math.max(at(latest), -PAST_SECS);
    heard = [{ ...first, from: end, startedAt: latest.startedAt }, ...heard.slice(1)];
  }
  const before: TimelineEntry[] = [];
  for (let i = plays.length - 1; i >= 0; i--) {
    const from = at(plays[i]);
    const to = Math.min(end, from + PAST_ENTRY_MAX_SECS);
    end = Math.min(end, from);
    if (from < -PAST_SECS || to <= t.heard - KEEP_SECS) break;
    if (to > from) before.unshift({ ...plays[i], from, to });
  }
  return [...before, ...heard].slice(-KEEP_ENTRIES);
}

/** Over before tuning in. One that just started at tune-in (0 to 0) isn't. */
export function isPast(entry: TimelineEntry): boolean {
  return entry.from < 0 && entry.to <= 0;
}

/** How long an entry was listened to: 0 for one from before tuning in. */
export function heardSecs(entry: TimelineEntry): number {
  return Math.max(0, entry.to - Math.max(0, entry.from));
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
  /** The entry on the air. */
  current: TimelineEntry | undefined;
  /** Where tuning in is, in px from the right edge; null when nothing from
   *  before it shows, or it has left the bar. */
  tunedIn: number | null;
}

/**
 * Lay the timeline out on a bar `barPx` wide. An entry wholly past the left
 * edge leaves the bar for the "earlier" chip, which then takes `chipPx` from
 * the bar's left end — so an entry wholly under the chip goes too, and the
 * label of one half under it starts where the chip ends. The entry on the air
 * never leaves.
 */
export function layoutTimeline(t: StationTimeline, barPx: number, chipPx: number): TimelineLayout {
  const entries = shownEntries(t);
  const current = t.onAir ? entries[entries.length - 1] : undefined;
  const spans = entries.map((entry) => ({ entry, ...entrySpan(entry, t.heard) }));
  const gone = (room: number) => spans.filter((s) => s.entry !== current && s.right >= room);
  const room = gone(barPx).length > 0 ? Math.max(0, barPx - chipPx) : barPx;
  const blocks: PlacedEntry[] = [];
  const earlier: TimelineEntry[] = [];
  for (const s of spans) {
    if (s.entry !== current && s.right >= room) earlier.unshift(s.entry);
    else blocks.push({ ...s, hidden: Math.min(s.width, Math.max(0, s.right + s.width - room)) });
  }
  const line = t.heard * TIMELINE_PX_PER_SEC;
  const tunedIn = line < room && blocks.some((b) => b.entry.from < 0) ? line : null;
  return { blocks, earlier, room, current, tunedIn };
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

/** A place to put what the station played before tuning in, once a plugin has
 *  answered: bound to this tune-in, so a late answer never lands on the next
 *  station. */
export function stationHistoryReceiver(): (plays: unknown) => void {
  const mine = live;
  return (plays) => {
    if (!mine || live !== mine) return;
    mine.timeline = takeHistory(mine.timeline, plays, (text) => streamVerdictFor(mine.stationName, text));
    publish();
  };
}

/** Tune in: a new timeline that grows while the station is heard. Returns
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
    mine.timeline = rereadSongs(mine.timeline, (text) => streamSong(text, mine.stationName), (text) => streamVerdictFor(mine.stationName, text));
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
