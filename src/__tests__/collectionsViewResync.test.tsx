// The Collections card from the Resync click on (#169): the click shows a
// state at once, the previous attempt's error goes away while the new run
// goes, and a resync that can't start says why instead of hanging.
import { describe, it, expect, afterEach, vi, beforeEach } from "vitest";
import { render, cleanup, fireEvent, screen, act } from "@testing-library/react";
import { useEffect, useState } from "react";
import type { Collection } from "../types";
import type { ResyncComplete, ResyncProgress } from "../hooks/useEventListeners";

// A plain function rather than a vi.fn() implementation: with vi.fn(), the
// rejecting call below failed the test even though the hook catches it.
let invokeImpl: (cmd: string, args?: unknown) => Promise<unknown> = async () => undefined;
const calls: unknown[][] = [];
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...a: [string, unknown?]) => { calls.push(a); return invokeImpl(...a); },
  convertFileSrc: (p: string) => p,
}));

const { useCollectionActions } = await import("../hooks/useCollectionActions");
const { CollectionsView } = await import("../components/CollectionsView");
const { displayedResyncProgress } = await import("../utils/resyncProgress");

const navidrome: Collection = {
  id: 5, kind: "subsonic", name: "Navidrome", path: null, url: "https://music.example.com", username: "alex",
  last_synced_at: 1_700_000_000, auto_update: false, auto_update_interval_mins: 60, enabled: true,
  last_sync_duration_secs: null, last_sync_error: "Connection refused",
} as Collection;

let api: {
  clear: (id?: number) => void;
  progress: (p: ResyncProgress | null) => void;
};

/** App's wiring, minus App: the hook, the displayed progress, the view. */
function Harness({ collections = [navidrome] }: { collections?: Collection[] }) {
  const [progress, setProgress] = useState<ResyncProgress | null>(null);
  const [complete, setComplete] = useState<ResyncComplete | null>(null);
  const actions = useCollectionActions({
    library: { loadLibrary: async () => undefined, loadTracks: async () => undefined },
    playback: { currentTrack: null, handleStop: () => undefined },
    queueHook: { queue: [], removeMultiple: () => undefined, rewritePathPrefix: () => undefined },
    collections,
    onLibraryChanged: () => undefined,
    onResyncStarting: () => setComplete(null),
    onResyncFailed: (collectionId, collectionName, error) =>
      setComplete({ collectionId, collectionName, newTracks: 0, removedTracks: 0, error }),
  });
  const { clearResyncingState } = actions;
  useEffect(() => {
    api = { clear: clearResyncingState, progress: setProgress };
  }, [clearResyncingState]);
  const shown = displayedResyncProgress(progress, actions.resyncingCollection);
  return (
    <CollectionsView
      collections={collections}
      onToggleEnabled={vi.fn()}
      onCheckConnection={vi.fn()}
      onConnectDrive={vi.fn()}
      connectingDriveId={null}
      onResync={actions.handleResyncCollection}
      onFullRescan={actions.handleFullRescanCollection}
      showAlbumArtistHint={false}
      onDismissAlbumArtistHint={vi.fn()}
      checkingConnectionId={null}
      connectionResult={null}
      resyncProgress={shown}
      resyncComplete={complete}
      onEdit={vi.fn()}
      onRemove={vi.fn()}
      onAddFolder={vi.fn()}
      onShowAddServer={vi.fn()}
      onAddMusicSource={vi.fn()}
      onPublish={vi.fn()}
      onOpenFolder={vi.fn()}
      onOpenUrl={vi.fn()}
      statsMap={new Map()}
    />
  );
}

const resyncButton = () => screen.getByTitle("Resync") as HTMLButtonElement;
const statusDot = () => document.querySelector(".collections-view-status") as HTMLElement;

beforeEach(() => { calls.length = 0; invokeImpl = async () => undefined; });
afterEach(cleanup);

describe("Collections card resync", () => {
  it("shows the previous attempt's error before anything is asked", () => {
    render(<Harness />);
    expect(screen.getByText(/Connection refused/)).toBeTruthy();
    expect(statusDot().className).toContain("collections-view-status-error");
    expect(resyncButton().disabled).toBe(false);
  });

  it("reacts on the click, before the backend reports anything", async () => {
    render(<Harness />);
    await act(async () => { fireEvent.click(resyncButton()); });

    expect(calls).toContainEqual(["resync_collection", { collectionId: 5, full: false }]);
    expect(resyncButton().disabled).toBe(true);
    expect(resyncButton().textContent).toBe("Resyncing…");
    expect(screen.getByText("Sync · Connecting…")).toBeTruthy();
    expect(document.querySelector(".collection-progress-indeterminate")).toBeTruthy();
    // The stored error is the last attempt's: hidden while this one runs.
    expect(screen.queryByText(/Connection refused/)).toBeNull();
    expect(statusDot().className).toContain("collections-view-status-syncing");
    expect(statusDot().title).toBe("Syncing…");
  });

  it("the backend's progress takes over the row once it arrives", async () => {
    render(<Harness />);
    await act(async () => { fireEvent.click(resyncButton()); });
    act(() => api.progress({ collectionId: 5, collectionName: "Navidrome", kind: "sync", scanned: 2, total: 8 }));
    expect(screen.getByText("Sync · Syncing… 2 / 8 albums")).toBeTruthy();
    expect(resyncButton().disabled).toBe(true);
  });

  it("another collection ending doesn't end this one's pending state", async () => {
    render(<Harness />);
    await act(async () => { fireEvent.click(resyncButton()); });
    act(() => api.clear(99));
    expect(screen.getByText("Sync · Connecting…")).toBeTruthy();
    act(() => api.clear(5));
    expect(screen.queryByText("Sync · Connecting…")).toBeNull();
    expect(resyncButton().disabled).toBe(false);
  });

  it("a resync that can't start shows why, in place of the old error", async () => {
    invokeImpl = async () => { throw "Couldn't read the sign-in for “Navidrome”: no row"; };
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined);
    render(<Harness />);
    await act(async () => { fireEvent.click(resyncButton()); });

    expect(screen.queryByText("Sync · Connecting…")).toBeNull();
    expect(screen.getByText(/Couldn't read the sign-in/)).toBeTruthy();
    // Shown once — the stored error line steps aside for the row's.
    expect(screen.queryByText(/Connection refused/)).toBeNull();
    expect(resyncButton().disabled).toBe(false);
    expect(err.mock.calls.map((c) => c[0])).toContain("Failed to resync collection:");
    err.mockRestore();
  });

  it("another collection's failed start doesn't show on the next one's row", async () => {
    const music = { ...navidrome, id: 6, kind: "local", name: "Music", path: "/music", url: null, last_sync_error: null } as Collection;
    invokeImpl = async () => { throw "Couldn't read the sign-in for “Navidrome”: no row"; };
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined);
    render(<Harness collections={[navidrome, music]} />);
    const cards = () => Array.from(document.querySelectorAll(".collections-view-card")) as HTMLElement[];
    const button = (card: HTMLElement) => card.querySelector('[title="Resync"]') as HTMLButtonElement;

    await act(async () => { fireEvent.click(button(cards()[0])); });
    expect(cards()[0].textContent).toContain("Couldn't read the sign-in");

    invokeImpl = async () => undefined;
    await act(async () => { fireEvent.click(button(cards()[1])); });
    expect(cards()[1].textContent).toContain("Quick rescan · Starting…");
    expect(cards()[1].textContent).not.toContain("Couldn't read the sign-in");
    expect(cards()[1].querySelector(".collection-progress-error")).toBeNull();
    err.mockRestore();
  });
});
