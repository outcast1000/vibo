import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { NowPlayingSlideImage } from "../components/NowPlayingSlideImage";
import { isSlideCapped, isVectorImage } from "../utils/nowPlayingArt";

const VIEW = { width: 1920, height: 1080 };
const square = (n: number) => ({ width: n, height: n });

describe("isSlideCapped", () => {
  it("stops a 300px cover short of a 1920x1080 view, and lets a 1000px one fill it", () => {
    expect(isSlideCapped(square(300), VIEW)).toBe(true);
    expect(isSlideCapped(square(1000), VIEW)).toBe(false);
  });

  it("lets a picture that covers at exactly 4x fill the view", () => {
    expect(isSlideCapped(square(480), VIEW)).toBe(false);
    expect(isSlideCapped(square(479), VIEW)).toBe(true);
  });

  it("is short when either axis is: a wide strip, a tall sliver", () => {
    expect(isSlideCapped({ width: 3000, height: 200 }, VIEW)).toBe(true);
    expect(isSlideCapped({ width: 200, height: 3000 }, VIEW)).toBe(true);
  });
});

describe("isVectorImage", () => {
  it("knows an SVG by its URL or data URI", () => {
    expect(isVectorImage("https://img/logo.SVG?v=2")).toBe(true);
    expect(isVectorImage("http://asset.localhost/C%3A%5Clogo.svg#a")).toBe(true);
    expect(isVectorImage("data:image/svg+xml;utf8,<svg/>")).toBe(true);
  });

  it("is not fooled by an svg elsewhere in the address", () => {
    expect(isVectorImage("https://img/photo.jpg?from=logo.svg")).toBe(false);
    expect(isVectorImage("data:image/png;base64,AAAA.svg")).toBe(false);
  });
});

describe("NowPlayingSlideImage", () => {
  let resize: () => void = () => {};
  let box = VIEW;

  beforeEach(() => {
    box = VIEW;
    vi.stubGlobal("ResizeObserver", class {
      constructor(cb: () => void) { resize = cb; }
      observe() { resize(); }
      disconnect() {}
    });
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(() => box.width);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(() => box.height);
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  function show(size: { width: number; height: number }, src = "https://img/a.jpg", layout: "fill" | "framed" = "fill") {
    const { container } = render(<NowPlayingSlideImage src={src} layout={layout} photo={false} />);
    const img = container.querySelector("img")!;
    Object.defineProperty(img, "naturalWidth", { value: size.width });
    Object.defineProperty(img, "naturalHeight", { value: size.height });
    return { img, load: () => fireEvent.load(img), backdrop: () => container.querySelector(".np-backdrop") };
  }

  it("stays hidden until its natural size is known", () => {
    const { img, load } = show(square(300));
    expect(img.className).toContain("np-slide-img--loading");
    load();
    expect(img.className).not.toContain("np-slide-img--loading");
  });

  it("holds a small picture at 4x, still, over its blurred copy", () => {
    const { img, load, backdrop } = show(square(300));
    load();
    expect(img.style.maxWidth).toBe("1200px");
    expect(img.style.maxHeight).toBe("1200px");
    expect(img.className).toContain("np-slide-img--capped");
    expect(img.className).not.toContain("--kb-");
    expect(backdrop()).not.toBeNull();
  });

  it("leaves a large picture as it was, camera move included", () => {
    const { img, load, backdrop } = show(square(1000));
    load();
    expect(img.className).toMatch(/np-fill-img--kb-/);
    expect(img.className).not.toContain("--capped");
    expect(backdrop()).toBeNull();
  });

  it("follows the view through a resize", () => {
    const { load, backdrop } = show(square(300));
    load();
    box = { width: 1100, height: 700 };
    act(() => resize());
    expect(backdrop()).toBeNull();
    box = VIEW;
    act(() => resize());
    expect(backdrop()).not.toBeNull();
  });

  it("exempts SVGs", () => {
    const { img, load, backdrop } = show(square(24), "https://img/logo.svg");
    load();
    expect(img.style.maxWidth).toBe("");
    expect(backdrop()).toBeNull();
  });

  it("applies to the framed layout, which never moves", () => {
    box = square(620);
    const { img, load, backdrop } = show(square(120), undefined, "framed");
    load();
    expect(img.className).toContain("np-art");
    expect(img.className).not.toContain("--kb-");
    expect(img.style.maxWidth).toBe("480px");
    expect(backdrop()).not.toBeNull();
  });
});
