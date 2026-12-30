import { useCallback, useEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { subscribe } from "../utils/tauriEvents";
import { stationAddresses } from "../utils/stationOpen";
import type { PluginTrack, StationAddress } from "../types/plugin";
import { useLatestRef } from "./useLatestRef";
import type { Notify } from "./useToasts";

/** `read_station_file`'s answer (station_file.rs). */
type StationFile =
  | { kind: "stations"; entries: Array<{ url: string; name: string | null }> }
  | { kind: "playlist" };

type OpenRequest =
  | { from: "address"; address: StationAddress | null }
  | { from: "files"; paths: string[] };

interface Deps {
  /** True once the saved queue is applied; before that the restore would
   *  replace what was opened. */
  restoreAppliedRef: React.RefObject<boolean>;
  /** The first plugin load is done: only then is "no plugin opens stations"
   *  an answer. */
  pluginsReady: boolean;
  /** Changes when the user starts a play or presses Stop
   *  (`usePlayback.userActMark`): what was opened before that is dropped. */
  userActMark: () => number;
  /** `usePlugins.openStation`: null when no active plugin opens stations. */
  askPlugin: (addresses: StationAddress[]) => Promise<PluginTrack[] | null>;
  /** Insert after the playing entry and start the first; the rest of the queue
   *  stays (`queueOps.playNext`). */
  playStations: (stations: PluginTrack[]) => void;
  /** `useQueue.loadPlaylistFile`; resolves with how many entries it played. */
  loadPlaylistFile: (path: string) => Promise<number>;
  onOpenExtensions: () => void;
  notify: Notify;
}

/** A lookup longer than this says it is running. */
export const OPENING_NOTICE_MS = 600;
/** Explorer opens a selection as one launch per file: wait for the rest. */
export const FILES_COALESCE_MS = 400;

const NO_STREAM = "Couldn't find a radio stream in that file";

/** "C:\\Radio\\Jazz FM.pls" → "Jazz FM". */
function fileStem(path: string): string {
  return (path.split(/[\\/]/).pop() ?? path).replace(/\.[^.]+$/, "");
}

/** What the files hold: every station in them, else the first playlist of songs. */
async function readFiles(paths: string[]): Promise<{ addresses: StationAddress[]; playlist: string | null; skipped: number }> {
  const files = await Promise.all(paths.map((path) => invoke<StationFile>("read_station_file", { path })));
  const addresses = files.flatMap((file, i) => {
    if (file.kind !== "stations") return [];
    // The plugin takes unnamed entries for mirrors of one station, which holds
    // within a file, not across several: there the file's name tells them apart.
    const fallback = paths.length > 1 ? fileStem(paths[i]) : null;
    return stationAddresses(file.entries.map((e) => ({ url: e.url, name: e.name || fallback })));
  });
  const playlists = paths.filter((_, i) => files[i].kind === "playlist");
  if (addresses.length > 0) return { addresses, playlist: null, skipped: playlists.length };
  return { addresses, playlist: playlists[0] ?? null, skipped: Math.max(0, playlists.length - 1) };
}

/**
 * Opens a radio station from outside the app — see utils/stationOpen.ts. What
 * arrives before the saved queue is applied waits for it, and a station also
 * for the plugins (a playlist of songs needs none). The newest open wins, and
 * anything the user plays or stops meanwhile beats it. A failure leaves the
 * queue as it was.
 */
export function useStationOpener(deps: Deps) {
  const depsRef = useLatestRef(deps);
  const waitingRef = useRef<{ request: OpenRequest; mark: number } | null>(null);
  const seqRef = useRef(0);
  const pluginWaitersRef = useRef<Array<() => void>>([]);

  const run = useCallback(async (request: OpenRequest, mark: number) => {
    const { askPlugin, playStations, loadPlaylistFile, onOpenExtensions, notify, userActMark } = depsRef.current;
    const seq = ++seqRef.current;
    const superseded = () => seq !== seqRef.current || mark !== userActMark();
    let notice: ReturnType<typeof setTimeout> | undefined;
    try {
      let addresses: StationAddress[];
      if (request.from === "files") {
        const read = await readFiles(request.paths);
        if (superseded()) return;
        if (read.skipped > 0) {
          notify(`${read.skipped} playlist file${read.skipped > 1 ? "s were" : " was"} skipped: one playlist opens at a time, and not together with stations`, { kind: "warning" });
        }
        if (read.playlist) {
          if (await loadPlaylistFile(read.playlist) === 0) notify("That playlist is empty", { kind: "warning" });
          return;
        }
        addresses = read.addresses;
      } else {
        addresses = request.address ? [request.address] : [];
      }
      if (addresses.length === 0) {
        notify(request.from === "files" ? NO_STREAM : "That link has no valid station address", { kind: "error" });
        return;
      }
      notice = setTimeout(() => {
        if (!superseded()) notify("Opening the station…");
      }, OPENING_NOTICE_MS);
      if (!depsRef.current.pluginsReady) await new Promise<void>((r) => pluginWaitersRef.current.push(r));
      if (superseded()) return;
      const stations = await askPlugin(addresses);
      if (superseded()) return;
      if (stations === null) {
        notify("Playing radio stations needs the Live Radio plugin. Install it or turn it on in Extensions.", {
          kind: "warning",
          action: { label: "Open Extensions", run: onOpenExtensions },
        });
      } else if (stations.length === 0) {
        notify("Couldn't find a radio stream at that address", { kind: "error" });
      } else {
        playStations(stations);
      }
    } catch (e) {
      console.error("Failed to open a radio station:", e);
      if (superseded()) return;
      const reason = e instanceof Error ? e.message : String(e);
      const what = request.from === "files" ? "file" : "station";
      notify(`Couldn't open the ${what}${reason ? `: ${reason}` : ""}`, { kind: "error" });
    } finally {
      clearTimeout(notice);
    }
  }, [depsRef]);

  const flush = useCallback(() => {
    if (!depsRef.current.restoreAppliedRef.current) return;
    const waiting = waitingRef.current;
    waitingRef.current = null;
    if (waiting) void run(waiting.request, waiting.mark);
  }, [depsRef, run]);

  const open = useCallback((request: OpenRequest) => {
    waitingRef.current = { request, mark: depsRef.current.userActMark() };
    flush();
  }, [depsRef, flush]);

  const openAddress = useCallback((address: StationAddress | null) => open({ from: "address", address }), [open]);
  const openFiles = useCallback((paths: string[]) => open({ from: "files", paths }), [open]);

  // Files from "Open with": the backend stash is the single consumption point,
  // the event a nudge (media_open.rs).
  const takeOpenedFiles = useCallback(async () => {
    try {
      const paths = await invoke<string[]>("take_pending_station_files");
      if (paths?.length) openFiles(paths);
    } catch (e) {
      console.error("Failed to take the opened station files:", e);
    }
  }, [openFiles]);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = subscribe("station-files-opened", () => {
      if (!depsRef.current.restoreAppliedRef.current) return; // taken after restore
      clearTimeout(timer);
      timer = setTimeout(() => void takeOpenedFiles(), FILES_COALESCE_MS);
    });
    return () => {
      clearTimeout(timer);
      unsubscribe();
    };
  }, [depsRef, takeOpenedFiles]);

  const { pluginsReady } = deps;
  useEffect(() => {
    if (pluginsReady) pluginWaitersRef.current.splice(0).forEach((go) => go());
  }, [pluginsReady]);

  const onRestoreApplied = useCallback(() => {
    flush();
    void takeOpenedFiles();
  }, [flush, takeOpenedFiles]);

  return { openAddress, openFiles, onRestoreApplied };
}
