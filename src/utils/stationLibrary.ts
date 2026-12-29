// "Is this song in the library?" for the songs on a live station's timeline
// (components/StationTimeline.tsx), asked once per song.
//
// The timeline re-renders once a second, so the answer can't be asked there:
// it is kept here by song, looked up through the backend's
// `find_track_by_metadata` (conventions → Track Matching by Metadata — never
// a JS string compare) the first time a block for that song is drawn, shared
// by every block of the same song, and dropped when the library changes (a
// scan or a download landing; App calls `forgetStationLibrary`), so only the
// songs still on screen are asked again.

import { useEffect, useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";
import { trackLikeKey } from "../likeKeys";
import type { StreamSong } from "./liveStream";

type Listener = () => void;

/** Answers by song key. Absent = not asked yet (or forgotten). */
const answers = new Map<string, boolean>();
/** Lookups on their way, by song key, so a song is asked once at a time. */
const pending = new Set<string>();
const listeners = new Set<Listener>();
/** Bumped by `forgetStationLibrary`: an answer asked before it is dropped. */
let generation = 0;

function notify(): void {
  for (const listener of listeners) listener();
}

function subscribe(listener: Listener): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** The song's key — the like store's, which folds case and accents. */
export function songLibraryKey(song: StreamSong): string {
  return trackLikeKey(song.title, song.artistName);
}

/** The cached answer: true / false, or undefined when not asked yet. */
export function inLibraryAnswer(key: string): boolean | undefined {
  return answers.get(key);
}

/** Ask the library about a song unless it was asked already or is being
 *  asked. A failed lookup is logged and counts as "not in the library" until
 *  the library changes, so a broken backend isn't asked every second. */
export function askInLibrary(song: StreamSong): void {
  const key = songLibraryKey(song);
  if (answers.has(key) || pending.has(key)) return;
  pending.add(key);
  const asked = generation;
  Promise.resolve()
    .then(() => invoke<{ id: number } | null>("find_track_by_metadata", {
      title: song.title, artistName: song.artistName, albumName: null,
    }))
    .then((row) => !!row)
    .catch((e) => {
      console.error("Failed to check the library for a song heard on the station:", e);
      return false;
    })
    .then((found) => {
      if (asked !== generation) return; // the library changed meanwhile: ask again
      pending.delete(key);
      answers.set(key, found);
      notify();
    });
}

/** The library changed: every answer may be out of date. The blocks on screen
 *  ask again; songs no longer shown aren't asked at all. */
export function forgetStationLibrary(): void {
  if (answers.size === 0 && pending.size === 0) return;
  generation++;
  answers.clear();
  pending.clear();
  notify();
}

/** Whether `song` is in the library: false until known. Asks once per song,
 *  and again after `forgetStationLibrary`. Null song → false, nothing asked. */
export function useSongInLibrary(song: StreamSong | null): boolean {
  const key = song ? songLibraryKey(song) : null;
  const answer = useSyncExternalStore(subscribe, () => (key ? answers.get(key) : undefined));
  // A lookup still out when the library changed is dropped, and the answer
  // stays unknown: the generation is what tells the effect to ask again.
  const asked = useSyncExternalStore(subscribe, () => generation);
  const title = song?.title;
  const artistName = song?.artistName;
  useEffect(() => {
    if (title === undefined || artistName === undefined || answer !== undefined) return;
    askInLibrary({ title, artistName });
  }, [title, artistName, answer, asked]);
  return answer === true;
}

/** Tests only: start from nothing. */
export function resetStationLibrary(): void {
  generation++;
  answers.clear();
  pending.clear();
}
