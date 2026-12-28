// What a plugin says a live station's title is: a song, or not one (an ad, a
// show's name, a jingle). The host's own reading (`parseStreamSong`) is a
// guess from the title's shape: "Morning Show - with Anna" looks like a song.
// A plugin that knows better (Live Radio asks its radio service, which also
// knows what the station keeps repeating) answers through
// `api.playback.setStreamSong`, and its answer replaces the guess everywhere
// the song on the air is read: the Now Playing view, the bars, likes, lookups,
// the station's timeline and the control API.
//
// Keyed by station name + title, so the answer holds when the title comes back
// later in the session. Held in memory only, a bounded number of answers.

import { useSyncExternalStore } from "react";
import type { StreamSong } from "./liveStream";

/** The answers kept; the oldest go first. */
export const STREAM_VERDICTS_MAX = 200;

/** A plugin's answer for one title: the song it names, or null for "not a song". */
export type StreamVerdict = StreamSong | null;
export type StreamVerdicts = ReadonlyMap<string, StreamVerdict>;

const MAX_TEXT = 1000;
const MAX_FIELD = 300;

let verdicts: StreamVerdicts = new Map();
const listeners = new Set<() => void>();

export function streamVerdictKey(stationName: string | null | undefined, text: string): string {
  return `${(stationName ?? "").trim().toLowerCase()}\n${text.replace(/\s+/g, " ").trim()}`;
}

/** The plugin's answer for this title, or undefined when no plugin gave one. */
export function streamVerdictFor(
  stationName: string | null | undefined,
  text: string,
  from: StreamVerdicts = verdicts,
): StreamVerdict | undefined {
  return from.get(streamVerdictKey(stationName, text));
}

function field(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const s = v.replace(/\s+/g, " ").trim();
  return s && s.length <= MAX_FIELD ? s : null;
}

/** A plugin's `song` as a verdict: `{ artistName, title }` with both filled,
 *  or null. Anything else is malformed (undefined). */
export function coerceStreamVerdict(song: unknown): StreamVerdict | undefined {
  if (song === null) return null;
  if (!song || typeof song !== "object") return undefined;
  const rec = song as Record<string, unknown>;
  const artistName = field(rec.artistName);
  const title = field(rec.title);
  return artistName && title ? { artistName, title } : undefined;
}

/** Record an answer. Returns false when the text is unusable. */
export function setStreamVerdict(stationName: string | null | undefined, text: string, verdict: StreamVerdict): boolean {
  if (typeof text !== "string" || !text.trim() || text.length > MAX_TEXT) return false;
  const key = streamVerdictKey(stationName, text);
  const before = verdicts.get(key);
  if (before !== undefined && sameVerdict(before, verdict)) return true;
  const next = new Map(verdicts);
  next.delete(key);
  next.set(key, verdict);
  while (next.size > STREAM_VERDICTS_MAX) next.delete(next.keys().next().value as string);
  verdicts = next;
  listeners.forEach((l) => l());
  return true;
}

function sameVerdict(a: StreamVerdict, b: StreamVerdict): boolean {
  return a === b || (a !== null && b !== null && a.artistName === b.artistName && a.title === b.title);
}

export function getStreamVerdicts(): StreamVerdicts {
  return verdicts;
}

export function subscribeStreamVerdicts(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** The answers, re-rendering when one arrives. */
export function useStreamVerdicts(): StreamVerdicts {
  return useSyncExternalStore(subscribeStreamVerdicts, getStreamVerdicts);
}

/** Forget every answer (tests). */
export function resetStreamVerdicts(): void {
  verdicts = new Map();
  listeners.forEach((l) => l());
}
