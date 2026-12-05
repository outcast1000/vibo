// Clicking "Search “x” on Spotify" must do what Enter on it does: run the
// catalog and keep the dropdown open for its results. It used to close the
// search instead. React swaps the clicked offer row for a spinner during the
// mousedown, so by the time the event reached the dropdown's click-outside
// listener its target was no longer inside the container, and the listener
// closed the search, dropping the run it had just started.
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, act, cleanup, fireEvent, screen } from "@testing-library/react";
import { flushSync } from "react-dom";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (cmd: string) =>
    cmd === "search_all" ? { artists: [], albums: [], tracks: [] } : null,
  ),
  convertFileSrc: (p: string) => `asset://${p}`,
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));

import { useCentralSearch } from "../hooks/useCentralSearch";
import { CentralSearchDropdown } from "../components/CentralSearchDropdown";
import type { PluginSearchProvider } from "../types/plugin";

const spotify: PluginSearchProvider = { pluginId: "spotify-browse", providerId: "search", name: "Spotify" };

type RunProviderSearch = Parameters<typeof useCentralSearch>[0]["runProviderSearch"];

function Harness({ runProviderSearch }: { runProviderSearch: RunProviderSearch }) {
  const cs = useCentralSearch({
    onPlayTrack: vi.fn(),
    onEnqueueTrack: vi.fn(),
    onCommitSearch: vi.fn(),
    onNavigateToArtist: vi.fn(),
    onNavigateToAlbum: vi.fn(),
    searchProviders: [spotify],
    runProviderSearch,
    onPlayPluginTrack: vi.fn(),
    onEnqueuePluginTrack: vi.fn(),
    onOpenPluginAlbum: vi.fn(),
    onOpenPluginArtist: vi.fn(),
  });
  return (
    <CentralSearchDropdown
      query={cs.query}
      onQueryChange={cs.setQuery}
      results={cs.results}
      items={cs.items}
      isOpen={cs.isOpen}
      highlightedIndex={cs.highlightedIndex}
      onKeyDown={cs.handleKeyDown}
      onResultClick={cs.handleResultClick}
      onClose={cs.close}
      getAlbumImage={() => null}
      getArtistImage={() => null}
      pluginViews={[]}
      onOpenPluginView={vi.fn()}
      pluginSections={cs.pluginSections}
    />
  );
}

afterEach(cleanup);

async function openWithQuery(q: string) {
  const input = screen.getByRole("textbox");
  fireEvent.focus(input);
  fireEvent.change(input, { target: { value: q } });
  // The library half is debounced (200ms) before the dropdown opens.
  await act(async () => {
    await new Promise((r) => setTimeout(r, 260));
  });
  return input;
}

describe("Cmd+K catalog offer", () => {
  it("a click runs the provider and keeps the dropdown open, like Enter", async () => {
    const runProviderSearch = vi.fn<RunProviderSearch>(() => new Promise(() => {})); // still running
    render(<Harness runProviderSearch={runProviderSearch} />);
    await openWithQuery("nirvana");

    const offer = screen.getByText(/Search “nirvana” on Spotify/).closest(".central-search-result")!;
    // In a browser React commits a click's update in a microtask, and that
    // microtask runs before the event bubbles past React's root to
    // `document`. A synchronous dispatch from a test never gives it that
    // chance, so commit it here, on <body>, between the two. Outside act() so
    // the update isn't held back until the dispatch is over.
    const commitMidDispatch = () => flushSync(() => {});
    document.body.addEventListener("mousedown", commitMidDispatch);
    const g = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
    const wasAct = g.IS_REACT_ACT_ENVIRONMENT;
    g.IS_REACT_ACT_ENVIRONMENT = false;
    try {
      offer.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
    } finally {
      g.IS_REACT_ACT_ENVIRONMENT = wasAct;
      document.body.removeEventListener("mousedown", commitMidDispatch);
    }
    await act(async () => {});

    expect(runProviderSearch).toHaveBeenCalledWith("spotify-browse", "search", "nirvana", expect.any(Number));
    // Still open, on the same query, with the provider's spinner in place.
    expect((screen.getByRole("textbox") as HTMLInputElement).value).toBe("nirvana");
    expect(screen.getByText("Spotify")).toBeTruthy();
    expect(screen.queryByText(/Search “nirvana” on Spotify/)).toBeNull();
  });

  it("a press outside the search still closes it", async () => {
    render(
      <>
        <Harness runProviderSearch={vi.fn()} />
        <button>elsewhere</button>
      </>,
    );
    await openWithQuery("nirvana");
    await act(async () => {
      fireEvent.mouseDown(screen.getByText("elsewhere"));
    });
    expect((screen.getByRole("textbox") as HTMLInputElement).value).toBe("");
  });
});
