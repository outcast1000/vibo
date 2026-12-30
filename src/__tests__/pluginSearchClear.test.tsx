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
// plugin when it was cleared, so the filtered results stayed. A clear now sends
// query "" — but only while a query is applied, so typing and deleting without
// submitting doesn't run a search.
function view(node: Partial<Extract<PluginViewData, { type: "search-input" }>> = {}): PluginViewData {
  return {
    type: "layout",
    direction: "vertical",
    children: [
      { type: "search-input", action: "search", placeholder: "Search stations", buttonLabel: "Search", ...node },
      { type: "text", content: "results" },
    ],
  };
}

function setup(data: PluginViewData) {
  const onAction = vi.fn();
  render(<PluginViewRenderer pluginName="Live Radio" currentTrack={null} data={data} onAction={onAction} />);
  const input = screen.getByPlaceholderText("Search stations") as HTMLInputElement;
  return { onAction, input };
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
