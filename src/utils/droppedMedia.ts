import type { QueueTrack } from "../types";
import { nextQueueKey } from "../queueEntry";

/** One media file resolved by the Rust `resolve_dropped_paths` command
 * (`DroppedTrack`): a Finder/Explorer drop, a file the OS asked us to open,
 * the probe's `open=`. Tags are read on the fly; the file need not be in the
 * library. */
export interface DroppedTrack {
  path: string;
  title: string;
  artist_name: string | null;
  album_artist_name: string | null;
  album_title: string | null;
  duration_secs: number | null;
  format: string | null;
}

/** The queue entry for a resolved file — one conversion for every caller. */
export function droppedToQueueTrack(d: DroppedTrack): QueueTrack {
  return {
    key: nextQueueKey(),
    path: d.path,
    title: d.title,
    artist_name: d.artist_name,
    album_artist_name: d.album_artist_name,
    album_title: d.album_title,
    duration_secs: d.duration_secs,
    format: d.format,
  };
}

const pathCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

/**
 * The files to play, from what the OS delivered (`take_pending_media_open`:
 * one array per delivery). One delivery keeps its order — Finder hands a
 * multi-file selection over as one, in the user's order. Several are sorted
 * by path (numbers compared as numbers, so "2 …" before "10 …"): Explorer opens
 * a selection as one process per file, arriving in no particular order, and an
 * album opened that way should still play 01, 02, 03. Duplicates are dropped.
 */
export function mergeOpenedBatches(batches: string[][]): string[] {
  const nonEmpty = batches.filter((b) => b.length > 0);
  const flat = nonEmpty.flat();
  const unique = [...new Set(flat)];
  return nonEmpty.length > 1 ? unique.sort(pathCollator.compare) : unique;
}
