// `isFetching` says an online fetch the cache asked for hasn't answered yet.
// `isResolved` turns true at the disk check, before that fetch answers, so a
// consumer that shows a stand-in only for an entity with no image at all (a
// live station's logo for an artist with no photo) needs both — without it the
// logo flashed in and was replaced by the photo seconds later.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, act, cleanup } from "@testing-library/react";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invoke(...args),
  convertFileSrc: (p: string) => `asset://${p}`,
}));
const handlers = new Map<string, (event: { payload: Record<string, unknown> }) => void>();
vi.mock("../utils/tauriEvents", () => ({
  subscribe: (name: string, handler: (event: { payload: Record<string, unknown> }) => void) => {
    handlers.set(name, handler);
    return () => handlers.delete(name);
  },
  combineUnlisten: (...stops: (() => void)[]) => () => stops.forEach((stop) => stop()),
}));

import { useImageCache } from "../hooks/useImageCache";

describe("useImageCache isFetching", () => {
  beforeEach(() => {
    invoke.mockReset();
    handlers.clear();
    invoke.mockImplementation((cmd: string) =>
      cmd === "get_entity_image" ? Promise.resolve(null) : Promise.resolve(undefined),
    );
  });
  afterEach(cleanup);

  async function missOnDisk(name: string) {
    const hook = renderHook(() => useImageCache("artist"));
    await act(async () => {
      hook.result.current.getImage(name);
      await Promise.resolve();
    });
    return hook;
  }

  it("is true from the disk miss until the fetch's image lands", async () => {
    const { result } = await missOnDisk("Air");
    expect(result.current.isResolved("Air")).toBe(true);
    expect(result.current.isFetching("Air")).toBe(true);
    act(() => handlers.get("artist-image-ready")!({ payload: { name: "Air", path: "/img/air.jpg" } }));
    expect(result.current.isFetching("Air")).toBe(false);
    expect(result.current.getImage("Air")).toContain("air.jpg");
  });

  it("is cleared by the fetch's failure, which the worker also sends for a skipped fetch", async () => {
    const { result } = await missOnDisk("Nobody");
    act(() => handlers.get("artist-image-error")!({ payload: { name: "Nobody", error: "no provider had an image recently" } }));
    expect(result.current.isFetching("Nobody")).toBe(false);
    expect(result.current.isResolved("Nobody")).toBe(true);
    expect(result.current.getImage("Nobody")).toBeNull();
  });

  it("is cleared when the fetch request itself fails", async () => {
    invoke.mockImplementation((cmd: string) =>
      cmd === "get_entity_image" ? Promise.resolve(null) : Promise.reject(new Error("ipc down")),
    );
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const { result } = await missOnDisk("Air");
    await act(async () => { await Promise.resolve(); });
    expect(result.current.isFetching("Air")).toBe(false);
    spy.mockRestore();
  });

  it("is never set by a peek, which doesn't fetch", async () => {
    const { result } = renderHook(() => useImageCache("artist"));
    await act(async () => {
      result.current.peekImage("Air");
      await Promise.resolve();
    });
    expect(result.current.isFetching("Air")).toBe(false);
  });
});
