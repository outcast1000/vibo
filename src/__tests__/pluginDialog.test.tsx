import { afterEach, describe, it, expect, vi } from "vitest";
import { cleanup, render, fireEvent, screen } from "@testing-library/react";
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

// Through the renderer: its children are rendered by the renderer's own
// recursion, and the node → component hand-off is where fields get dropped.
const DIALOG: PluginViewData = {
  type: "dialog",
  title: "Add a station",
  children: [{ type: "text-input", placeholder: "Stream address", action: "form-url", value: "" }],
  buttons: [{ label: "Add", action: "add-own", variant: "accent" }],
  cancelAction: "close-add",
};

describe("plugin dialog", () => {
  it("renders its children inside a modal with the plugin's buttons", () => {
    const onAction = vi.fn();
    render(<PluginViewRenderer pluginName="Live Radio" currentTrack={null} data={DIALOG} onAction={onAction} />);
    expect(screen.getByRole("dialog", { name: "Add a station" })).toBeTruthy();
    expect(screen.getByPlaceholderText("Stream address")).toBeTruthy();
    fireEvent.click(screen.getByText("Add"));
    expect(onAction).toHaveBeenLastCalledWith("add-own", undefined);
  });

  it("reports Cancel and Escape, and never closes itself", () => {
    const onAction = vi.fn();
    render(<PluginViewRenderer pluginName="Live Radio" currentTrack={null} data={DIALOG} onAction={onAction} />);
    fireEvent.click(screen.getByText("Cancel"));
    expect(onAction).toHaveBeenLastCalledWith("close-add");
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onAction).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("disables a button the plugin disables", () => {
    const busy: PluginViewData = { ...DIALOG, buttons: [{ label: "Adding…", action: "add-own", disabled: true }] } as PluginViewData;
    render(<PluginViewRenderer pluginName="Live Radio" currentTrack={null} data={busy} />);
    expect((screen.getByText("Adding…") as HTMLButtonElement).disabled).toBe(true);
  });
});
