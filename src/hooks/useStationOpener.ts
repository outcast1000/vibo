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
  | { from: "file"; path: string };

interface Deps {
  /** True once the saved queue is applied; before that the restore would
   *  replace what was opened. */
  restoreAppliedRef: React.RefObject<boolean>;
  /** The first plugin load is done: only then is "no plugin opens stations"
   *  an answer. */
  pluginsReady: boolean;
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

const NO_STREAM = "Couldn't find a radio stream in that file";

/**
 * Opens a radio station from outside the app — see utils/stationOpen.ts. What
 * arrives before the saved queue is applied and the plugins are loaded waits.
 * The newest open wins: one still being looked up is dropped when another is
 * asked for. A failure leaves the queue as it was.
 */
export function useStationOpener(deps: Deps) {
  const depsRef = useLatestRef(deps);
  const waitingRef = useRef<OpenRequest[]>([]);
  const seqRef = useRef(0);

  const run = useCallback(async (request: OpenRequest) => {
    const { askPlugin, playStations, loadPlaylistFile, onOpenExtensions, notify } = depsRef.current;
    const seq = ++seqRef.current;
    let notice: ReturnType<typeof setTimeout> | undefined;
    try {
      let addresses: StationAddress[];
      if (request.from === "file") {
        const file = await invoke<StationFile>("read_station_file", { path: request.path });
        if (seq !== seqRef.current) return;
        if (file.kind === "playlist") {
          if (await loadPlaylistFile(request.path) === 0) notify("That playlist is empty", { kind: "warning" });
          return;
        }
        addresses = stationAddresses(file.entries);
      } else {
        addresses = request.address ? [request.address] : [];
      }
      if (addresses.length === 0) {
        notify(request.from === "file" ? NO_STREAM : "That link has no valid station address", { kind: "error" });
        return;
      }
      notice = setTimeout(() => {
        if (seq === seqRef.current) notify("Opening the station…");
      }, OPENING_NOTICE_MS);
      const stations = await askPlugin(addresses);
      if (seq !== seqRef.current) return;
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
      if (seq !== seqRef.current) return;
      const reason = e instanceof Error ? e.message : String(e);
      notify(`Couldn't open the station${reason ? `: ${reason}` : ""}`, { kind: "error" });
    } finally {
      clearTimeout(notice);
    }
  }, [depsRef]);

  const flush = useCallback(() => {
    const { restoreAppliedRef, pluginsReady } = depsRef.current;
    if (!restoreAppliedRef.current || !pluginsReady) return;
    // The newest wins, so an older one waiting would be dropped anyway.
    const latest = waitingRef.current.splice(0).pop();
    if (latest) void run(latest);
  }, [depsRef, run]);

  const open = useCallback((request: OpenRequest) => {
    waitingRef.current.push(request);
    flush();
  }, [flush]);

  const openAddress = useCallback((address: StationAddress | null) => open({ from: "address", address }), [open]);
  const openFile = useCallback((path: string) => open({ from: "file", path }), [open]);

  // Files from "Open with": the backend stash is the single consumption point,
  // the event a nudge (media_open.rs).
  const takeOpenedFiles = useCallback(async () => {
    try {
      const paths = await invoke<string[]>("take_pending_station_files");
      if (paths?.length) openFile(paths[0]);
    } catch (e) {
      console.error("Failed to take the opened station files:", e);
    }
  }, [openFile]);

  useEffect(() => subscribe("station-files-opened", () => {
    if (depsRef.current.restoreAppliedRef.current) void takeOpenedFiles(); // else taken after restore
  }), [depsRef, takeOpenedFiles]);

  const { pluginsReady } = deps;
  useEffect(() => {
    if (pluginsReady) flush();
  }, [pluginsReady, flush]);

  const onRestoreApplied = useCallback(() => {
    flush();
    void takeOpenedFiles();
  }, [flush, takeOpenedFiles]);

  return { openAddress, openFile, onRestoreApplied };
}
