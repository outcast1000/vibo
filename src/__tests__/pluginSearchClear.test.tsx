import { afterEach, describe, it, expect, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { PluginViewRenderer } from "../components/PluginViewRenderer";
import type { PluginViewData } from "../types/plugin";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn().mockResolvedValue(null),
  convertFileSrc: (p: string) => p,
}));
vi.mock("../utils/tauriEvents", () => ({
  subscribe: () => () => {},
  safeUnlisten: () => {},
  combineUnlisten: () => () => {},
}));

afterEach(cleanup);

// Issue #180: a submit-only search box (Live Radio's Discover) never told the
// plugin when it was cleared, so the filtered results stayed. A box that opts
// in with `resetOnClear` now sends query "" on a clear — but only while a query
// is applied, so typing and deleting without submitting doesn't run a search.
// Opt-in, because a submit-only action isn't always a search (add a magnet,
// start a download, a button that turns into Cancel).
function view(node: Partial<Extract<PluginViewData, { type: "search-input" }>> = {}): PluginViewData {
  return {
    type: "layout",
    direction: "vertical",
    children: [
      { type: "search-input", action: "search", placeholder: "Search stations", buttonLabel: "Search", resetOnClear: true, ...node },
      { type: "text", content: "results" },
    ],
  };
}

function setup(data: PluginViewData) {
  const onAction = vi.fn();
  const utils = render(<PluginViewRenderer pluginName="Live Radio" currentTrack={null} data={data} onAction={onAction} />);
  const input = screen.getByPlaceholderText("Search stations") as HTMLInputElement;
  return { onAction, input, ...utils };
}

describe("plugin search box clear in submit-only mode", () => {
  it("× after a search resets the results once", () => {
    const { onAction, input } = setup(view());
    fireEvent.change(input, { target: { value: "off radio" } });
    expect(onAction).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    expect(onAction).toHaveBeenLastCalledWith("search", { query: "off radio" });

    fireEvent.click(screen.getByTitle("Clear search"));
    expect(input.value).toBe("");
    expect(onAction).toHaveBeenCalledTimes(2);
    expect(onAction).toHaveBeenLastCalledWith("search", { query: "" });

    // Escape on the now-empty box asks nothing more.
    fireEvent.keyDown(input, { key: "Escape" });
    expect(onAction).toHaveBeenCalledTimes(2);
  });

  it("Escape and deleting by hand reset too", () => {
    const { onAction, input } = setup(view());
    fireEvent.change(input, { target: { value: "jazz" } });
    fireEvent.keyDown(input, { key: "Enter" });
    fireEvent.keyDown(input, { key: "Escape" });
    expect(onAction).toHaveBeenLastCalledWith("search", { query: "" });

    fireEvent.change(input, { target: { value: "rock" } });
    fireEvent.keyDown(input, { key: "Enter" });
    fireEvent.change(input, { target: { value: "ro" } });
    expect(onAction).toHaveBeenCalledTimes(3);
    fireEvent.change(input, { target: { value: "" } });
    expect(onAction).toHaveBeenCalledTimes(4);
    expect(onAction).toHaveBeenLastCalledWith("search", { query: "" });
  });

  it("a clear with nothing applied asks nothing", () => {
    const { onAction, input } = setup(view());
    fireEvent.change(input, { target: { value: "off" } });
    fireEvent.click(screen.getByTitle("Clear search"));
    expect(onAction).not.toHaveBeenCalled();
  });

  it("the plugin's own value counts as applied", () => {
    const { onAction } = setup(view({ value: "off radio" }));
    fireEvent.click(screen.getByTitle("Clear search"));
    expect(onAction).toHaveBeenCalledWith("search", { query: "" });
  });

  it("a box without resetOnClear never fires on a clear", () => {
    const { onAction, input } = setup(view({ resetOnClear: undefined }));
    fireEvent.change(input, { target: { value: "magnet:?xt=1" } });
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    fireEvent.click(screen.getByTitle("Clear search"));
    fireEvent.change(input, { target: { value: "x" } });
    fireEvent.keyDown(input, { key: "Escape" });
    expect(onAction).toHaveBeenCalledTimes(1);
  });

  it("follows the plugin's value when it redraws", () => {
    const onAction = vi.fn();
    const { rerender } = render(
      <PluginViewRenderer pluginName="Live Radio" currentTrack={null} data={view()} onAction={onAction} />,
    );
    // The plugin applied "rock" from another control: a clear must reset it.
    rerender(<PluginViewRenderer pluginName="Live Radio" currentTrack={null} data={view({ value: "rock" })} onAction={onAction} />);
    const input = screen.getByPlaceholderText("Search stations") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "r" } });
    fireEvent.change(input, { target: { value: "" } });
    expect(onAction).toHaveBeenCalledWith("search", { query: "" });
    onAction.mockClear();
    // The plugin reset its own filter: a clear has nothing to reset.
    rerender(<PluginViewRenderer pluginName="Live Radio" currentTrack={null} data={view({ value: "" })} onAction={onAction} />);
    fireEvent.change(input, { target: { value: "x" } });
    fireEvent.change(input, { target: { value: "" } });
    expect(onAction).not.toHaveBeenCalled();
  });

  it("keeps the seeded query applied after the seed is used up", () => {
    const onAction = vi.fn();
    const props = { pluginName: "Live Radio", currentTrack: null, data: view(), onAction };
    const { rerender } = render(<PluginViewRenderer {...props} searchSeed={{ text: "jazz", nonce: 1 }} onSearchSeedConsumed={() => {}} />);
    expect(onAction).toHaveBeenCalledWith("search", { query: "jazz" });
    // App drops the seed once consumed; the box must not remount and forget it.
    rerender(<PluginViewRenderer {...props} />);
    const input = screen.getByPlaceholderText("Search stations") as HTMLInputElement;
    expect(input.value).toBe("jazz");
    fireEvent.click(screen.getByTitle("Clear search"));
    expect(onAction).toHaveBeenLastCalledWith("search", { query: "" });
  });

  it("submitOnly without a button behaves the same", () => {
    const { onAction, input } = setup(view({ buttonLabel: undefined, submitOnly: true }));
    fireEvent.change(input, { target: { value: "x" } });
    fireEvent.keyDown(input, { key: "Enter" });
    fireEvent.click(screen.getByTitle("Clear search"));
    expect(onAction).toHaveBeenLastCalledWith("search", { query: "" });
  });

  it("a live box still searches on every change", () => {
    const { onAction, input } = setup(view({ buttonLabel: undefined }));
    fireEvent.change(input, { target: { value: "a" } });
    fireEvent.click(screen.getByTitle("Clear search"));
    expect(onAction.mock.calls).toEqual([["search", { query: "a" }], ["search", { query: "" }]]);
  });
});
