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
  /** Changes when the user starts or resumes a play, or presses Stop
   *  (`usePlayback.userActMark`): what was opened before that is dropped. */
  userActMark: () => number;
  /** `usePlugins.openStation`: null when no active plugin opens stations. */
  askPlugin: (addresses: StationAddress[]) => Promise<PluginTrack[] | null>;
  /** Insert after the playing entry and start the first; the rest of the queue
   *  stays (`queueOps.playNext`). */
  playStations: (stations: PluginTrack[]) => void;
  /** `useQueue.loadPlaylistFile`; resolves with how many entries it played,
   *  null when `stillWanted` turned it down. */
  loadPlaylistFile: (path: string, stillWanted: () => boolean) => Promise<number | null>;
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

/** When something was asked for: its place among the opens, and
 *  `userActMark` at that moment — not when its files were finally read. */
interface Ticket {
  seq: number;
  mark: number;
}

/** What the files hold: every station in them, else the first playlist of songs. */
async function readFiles(paths: string[]): Promise<{ addresses: StationAddress[]; playlist: string | null; skipped: number }> {
  const files = await Promise.all(paths.map((path) => invoke<StationFile>("read_station_file", { path })));
  const addresses = files.flatMap((file, i) => {
    if (file.kind !== "stations") return [];
    // The plugin takes unnamed entries for mirrors of one station, which holds
    // within a file, not across several: there the file's name tells them apart.
    // Not beside a named entry: there an unnamed one is a mirror of it.
    const addresses = stationAddresses(file.entries);
    if (paths.length === 1 || addresses.some((a) => a.name)) return addresses;
    return addresses.map((a) => ({ ...a, name: fileStem(paths[i]) }));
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
  const waitingRef = useRef<{ request: OpenRequest; ticket: Ticket } | null>(null);
  const seqRef = useRef(0);
  // The files the OS opened whose stations haven't landed yet: a later delivery
  // of the same Explorer selection joins them instead of replacing them.
  const openingFilesRef = useRef<{ paths: string[]; ticket: Ticket } | null>(null);
  const pluginWaitersRef = useRef<Array<() => void>>([]);

  const takeTicket = useCallback(
    (): Ticket => ({ seq: ++seqRef.current, mark: depsRef.current.userActMark() }),
    [depsRef],
  );

  const run = useCallback(async (request: OpenRequest, ticket: Ticket) => {
    const { askPlugin, playStations, loadPlaylistFile, onOpenExtensions, notify, userActMark } = depsRef.current;
    const superseded = () => ticket.seq !== seqRef.current || ticket.mark !== userActMark();
    if (superseded()) return;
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
          if (await loadPlaylistFile(read.playlist, () => !superseded()) === 0) notify("That playlist is empty", { kind: "warning" });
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
      if (openingFilesRef.current?.ticket === ticket && !superseded()) openingFilesRef.current = null;
    }
  }, [depsRef]);

  const flush = useCallback(() => {
    if (!depsRef.current.restoreAppliedRef.current) return;
    const waiting = waitingRef.current;
    waitingRef.current = null;
    if (waiting) void run(waiting.request, waiting.ticket);
  }, [depsRef, run]);

  const open = useCallback((request: OpenRequest) => {
    waitingRef.current = { request, ticket: takeTicket() };
    flush();
  }, [takeTicket, flush]);

  const openAddress = useCallback((address: StationAddress | null) => open({ from: "address", address }), [open]);
  const openFiles = useCallback((paths: string[]) => open({ from: "files", paths }), [open]);

  // Files from "Open with": the backend stash is the single consumption point,
  // the event a nudge (media_open.rs).
  const takeOpenedFiles = useCallback(async (ticket: Ticket) => {
    let taken: string[] = [];
    try {
      taken = (await invoke<string[]>("take_pending_station_files")) ?? [];
    } catch (e) {
      console.error("Failed to take the opened station files:", e);
    }
    if (ticket.mark !== depsRef.current.userActMark()) return;
    const paths = [...new Set([...(openingFilesRef.current?.paths ?? []), ...taken])];
    if (paths.length === 0) return;
    openingFilesRef.current = { paths, ticket };
    void run({ from: "files", paths }, ticket);
  }, [depsRef, run]);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let last: Ticket | null = null;
    const unsubscribe = subscribe("station-files-opened", () => {
      const { restoreAppliedRef, userActMark } = depsRef.current;
      if (!restoreAppliedRef.current) return; // taken after restore
      // Something else was opened, played or stopped since the last delivery:
      // its files are done with, and this one starts over.
      if (!last || last.seq !== seqRef.current || last.mark !== userActMark()) openingFilesRef.current = null;
      const ticket = takeTicket();
      last = ticket;
      clearTimeout(timer);
      timer = setTimeout(() => void takeOpenedFiles(ticket), FILES_COALESCE_MS);
    });
    return () => {
      clearTimeout(timer);
      unsubscribe();
    };
  }, [depsRef, takeTicket, takeOpenedFiles]);

  const { pluginsReady } = deps;
  useEffect(() => {
    if (pluginsReady) pluginWaitersRef.current.splice(0).forEach((go) => go());
  }, [pluginsReady]);

  const onRestoreApplied = useCallback(() => {
    flush();
    // No new place in the order: with no file waiting, a link just flushed
    // must stay the newest.
    const ticket: Ticket = { seq: seqRef.current, mark: depsRef.current.userActMark() };
    void takeOpenedFiles(ticket);
  }, [depsRef, flush, takeOpenedFiles]);

  return { openAddress, openFiles, onRestoreApplied };
}
