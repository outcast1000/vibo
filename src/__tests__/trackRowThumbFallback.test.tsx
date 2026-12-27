import { afterEach, describe, it, expect, vi } from "vitest";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { TrackRow } from "../components/TrackRow";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn().mockResolvedValue(null),
  convertFileSrc: (p: string) => p,
}));

afterEach(cleanup);

// A plugin row's image that can't load (a radio station whose directory logo
// 404s) must end on the placeholder, never on WebKit's "?" broken-image glyph.
function row(url: string) {
  return (
    <TrackRow
      thumb={{ kind: "image", url, track: { artist_name: "Greece" } }}
      title="Radio Locomotiva"
      subtitle="Greece · punk rock"
    />
  );
}

describe("TrackRow image thumbnail fallback", () => {
  it("swaps a failed image for the placeholder and keeps it through re-renders", () => {
    const view = render(row("https://dead.example/logo.jpg"));
    const img = view.container.querySelector("img")!;
    act(() => { fireEvent.error(img); });
    expect(view.container.querySelector("img")).toBeNull();
    // The plugin view redraws the row often (on-air updates): same url, still failed.
    view.rerender(row("https://dead.example/logo.jpg"));
    view.rerender(row("https://dead.example/logo.jpg"));
    expect(view.container.querySelector("img")).toBeNull();
  });

  it("gives a new url a clean attempt", () => {
    const view = render(row("https://dead.example/logo.jpg"));
    act(() => { fireEvent.error(view.container.querySelector("img")!); });
    view.rerender(row("https://good.example/logo.png"));
    expect(view.container.querySelector("img")?.getAttribute("src")).toBe("https://good.example/logo.png");
  });

  // `complete` with no width is how a finished-but-broken image reads — and also
  // how WebKit reports a loaded SVG with no intrinsic size. `decode()` tells them
  // apart: it rejects only for the broken one.
  function finishedWithNoWidth(decode: () => Promise<void>) {
    const spies = [
      vi.spyOn(HTMLImageElement.prototype, "complete", "get").mockReturnValue(true),
      vi.spyOn(HTMLImageElement.prototype, "naturalWidth", "get").mockReturnValue(0),
    ];
    const had = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, "decode");
    Object.defineProperty(HTMLImageElement.prototype, "decode", { value: decode, configurable: true, writable: true });
    return () => {
      spies.forEach((s) => s.mockRestore());
      if (had) Object.defineProperty(HTMLImageElement.prototype, "decode", had);
      else delete (HTMLImageElement.prototype as { decode?: unknown }).decode;
    };
  }

  it("catches an image that had already failed before React listened", async () => {
    const restore = finishedWithNoWidth(() => Promise.reject(new Error("EncodingError")));
    try {
      const view = render(row("https://dead.example/logo.jpg"));
      await act(async () => {});
      expect(view.container.querySelector("img")).toBeNull();
    } finally {
      restore();
    }
  });

  it("keeps a cached SVG logo that has no intrinsic size", async () => {
    const restore = finishedWithNoWidth(() => Promise.resolve());
    try {
      const view = render(row("https://station.example/logo.svg"));
      await act(async () => {});
      expect(view.container.querySelector("img")?.getAttribute("src")).toBe("https://station.example/logo.svg");
    } finally {
      restore();
    }
  });
});
