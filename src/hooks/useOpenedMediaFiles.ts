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

interface Deps {
  /** True once the saved queue is applied; before that the restore would
   * replace what was opened, so the files wait in the backend stash. */
  restoreAppliedRef: React.RefObject<boolean>;
  /** useQueue.playTracks — the opened files **replace the queue** (owner
   * decision, 2026-12-20); the queue they replace is kept by Back / Latest play. */
  playTracks: (tracks: QueueTrack[], startIndex: number) => unknown;
  notify: Notify;
}

/**
 * Audio and video files the OS asked us to open (Finder / Explorer "Open with",
 * a double-click with Vibo as the default). The backend stash is the single
 * consumption point and the `media-files-opened` event only a nudge — see
 * `media_open.rs`. Returns `onRestoreApplied`, which App calls once the saved
 * queue is in place, so a file that launched the app plays then.
 */
export function useOpenedMediaFiles(deps: Deps) {
  const depsRef = useLatestRef(deps);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const consume = useCallback(async () => {
    const { playTracks, notify } = depsRef.current;
    try {
      const batches = await invoke<string[][]>("take_pending_media_open");
      const paths = mergeOpenedBatches(batches);
      if (paths.length === 0) return;
      const resolved = await invoke<DroppedTrack[]>("resolve_dropped_paths", { paths });
      if (resolved.length === 0) {
        notify(
          paths.length === 1 ? "Couldn't open that file — it may have been moved" : "Couldn't open those files — they may have been moved",
          { kind: "warning" },
        );
        return;
      }
      playTracks(resolved.map(droppedToQueueTrack), 0);
    } catch (e) {
      console.error("Failed to play the opened files:", e);
      notify("Couldn't play the opened files", { kind: "error" });
    }
  }, [depsRef]);

  const schedule = useCallback(() => {
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      void consume();
    }, OPEN_COALESCE_MS);
  }, [consume]);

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
