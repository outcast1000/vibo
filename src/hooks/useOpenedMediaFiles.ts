import { useCallback, useEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { QueueTrack } from "../types";
import { subscribe } from "../utils/tauriEvents";
import { droppedToQueueTrack, mergeOpenedBatches, type DroppedTrack } from "../utils/droppedMedia";
import { useLatestRef } from "./useLatestRef";
import type { Notify } from "./useToasts";

/** How long to wait for more files after one arrives: Explorer opens a
 * multi-file selection as one process per file, each a separate delivery a
 * few hundred milliseconds apart, and they should make one queue. */
export const OPEN_COALESCE_MS = 400;

/** Files that arrive this soon after an Open with play landed (Explorer's
 * slower processes, a batch that came in while the last one was still being
 * read) join that play instead of replacing it. Short, so opening another
 * file on purpose a moment later still starts afresh. */
export const OPEN_APPEND_WINDOW_MS = 3000;

interface Deps {
  /** True once the saved queue is applied; before that the restore would
   * replace what was opened, so the files wait in the backend stash. */
  restoreAppliedRef: React.RefObject<boolean>;
  /** useQueue.playTracks — the opened files **replace the queue** (owner
   * decision, 2026-12-20); the queue they replace is kept by Back / Latest play.
   * Returns the play generation. */
  playTracks: (tracks: QueueTrack[], startIndex: number) => number;
  /** useQueue.appendToPlaySession — appends only while that play is still the
   * current one (null once the user played or cleared something else). */
  appendToPlaySession: (gen: number, tracks: QueueTrack[]) => unknown;
  notify: Notify;
}

/** The Open with play late files may still join. */
interface OpenSession {
  gen: number;
  /** When the last batch landed in it (after its tags were read). */
  landedAt: number;
  paths: Set<string>;
}

/**
 * Audio and video files the OS asked us to open (Finder / Explorer "Open with",
 * a double-click with Vibo as the default). The backend stash is the single
 * consumption point and the `media-files-opened` event only a nudge — see
 * `media_open.rs`. Returns `onRestoreApplied`, which App calls once the saved
 * queue is in place, so a file that launched the app plays then.
 *
 * One batch is taken at a time: a nudge while one is still being read waits
 * for it, and a batch landing within `OPEN_APPEND_WINDOW_MS` of the last one
 * is appended to that play — otherwise a slow tag read or a slow Explorer
 * process replaced the first files with the later ones.
 */
export function useOpenedMediaFiles(deps: Deps) {
  const depsRef = useLatestRef(deps);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const busyRef = useRef(false);
  const againRef = useRef(false);
  const sessionRef = useRef<OpenSession | null>(null);

  const consume = useCallback(async (): Promise<boolean> => {
    const { playTracks, appendToPlaySession, notify } = depsRef.current;
    try {
      const batches = await invoke<string[][]>("take_pending_media_open");
      const paths = mergeOpenedBatches(batches);
      if (paths.length === 0) return false;
      const resolved = await invoke<DroppedTrack[]>("resolve_dropped_paths", { paths });
      if (resolved.length === 0) {
        notify(
          paths.length === 1 ? "Couldn't open that file — it may have been moved" : "Couldn't open those files — they may have been moved",
          { kind: "warning" },
        );
        return false;
      }
      const now = Date.now();
      const session = sessionRef.current;
      if (session && now - session.landedAt <= OPEN_APPEND_WINDOW_MS) {
        const fresh = resolved.filter((d) => !session.paths.has(d.path));
        if (fresh.length === 0) {
          session.landedAt = now;
          return true;
        }
        if (appendToPlaySession(session.gen, fresh.map(droppedToQueueTrack))) {
          for (const d of fresh) session.paths.add(d.path);
          session.landedAt = now;
          return true;
        }
        // The user started something else meanwhile: a new play, below.
      }
      const gen = playTracks(resolved.map(droppedToQueueTrack), 0);
      sessionRef.current = { gen, landedAt: now, paths: new Set(resolved.map((d) => d.path)) };
      return true;
    } catch (e) {
      console.error("Failed to play the opened files:", e);
      notify("Couldn't play the opened files", { kind: "error" });
      return false;
    }
  }, [depsRef]);

  const scheduleRef = useRef<() => void>(() => {});
  const run = useCallback(async () => {
    if (busyRef.current) {
      againRef.current = true; // taken as soon as this one lands
      return;
    }
    busyRef.current = true;
    try {
      await consume();
    } finally {
      busyRef.current = false;
      if (againRef.current) {
        againRef.current = false;
        scheduleRef.current();
      }
    }
  }, [consume]);

  const schedule = useCallback(() => {
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      void run();
    }, OPEN_COALESCE_MS);
  }, [run]);
  useEffect(() => {
    scheduleRef.current = schedule;
  }, [schedule]);

  useEffect(() => {
    const stop = subscribe("media-files-opened", () => {
      if (!depsRef.current.restoreAppliedRef.current) return; // taken after restore applies
      schedule();
    });
    return () => {
      stop();
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, [depsRef, schedule]);

  return { onRestoreApplied: schedule };
}
