import { afterEach, describe, expect, it, vi } from "vitest";
import { useState } from "react";
import { act, cleanup, render } from "@testing-library/react";
import {
  accessibleName,
  clickTarget,
  describeElement,
  findTargets,
  pressKeys,
  queryTargets,
  resolveTarget,
  typeIntoTarget,
} from "../utils/uiInput";
import { parseKeyCombo } from "../utils/uiControl";

/**
 * The DOM half of the control API's generic input. jsdom has no layout and no
 * hit-testing, which the resolver is written to tolerate — so these assert
 * the naming, the protection rules and that React really sees the events.
 */

const NO_CURSOR = { cursor: false };

afterEach(() => cleanup());

function Editor({ onSave }: { onSave: (value: string) => void }) {
  const [value, setValue] = useState("");
  return (
    <div>
      <div className="label">Album artist</div>
      <input aria-label="Album artist" value={value} onChange={(e) => setValue(e.target.value)} />
      <label>Year <input type="number" /></label>
      <button onClick={() => onSave(value)}>Save Changes</button>
      <button disabled>Disabled one</button>
      <button aria-hidden="true">Hidden</button>
      <button>Twice</button>
      <button>Twice</button>
      <button data-testid="icon-only"><svg /></button>
      <div data-ui-input-protected="">
        <button>Allow and enable</button>
      </div>
    </div>
  );
}

describe("accessible names", () => {
  it("reads aria-label, a wrapping label, and text, in that order", () => {
    render(<Editor onSave={() => {}} />);
    expect(findTargets(document, { role: "field", name: "album ARTIST" })).toHaveLength(1);
    expect(findTargets(document, { role: "field", name: "Year" })).toHaveLength(1);
    expect(accessibleName(resolveTarget(document, { role: "button", name: "Save Changes" }))).toBe("Save Changes");
  });

  it("skips hidden elements and finds unnamed ones by test id", () => {
    render(<Editor onSave={() => {}} />);
    expect(findTargets(document, { role: "button", name: "Hidden" })).toHaveLength(0);
    expect(resolveTarget(document, { role: "any", testId: "icon-only" }).tagName).toBe("BUTTON");
  });

  it("asks for an index when a name is ambiguous, and honours one", () => {
    render(<Editor onSave={() => {}} />);
    expect(() => resolveTarget(document, { role: "button", name: "Twice" })).toThrow(/2 visible matches.*index/);
    const buttons = findTargets(document, { role: "button", name: "Twice" });
    expect(resolveTarget(document, { role: "button", name: "Twice", index: 1 })).toBe(buttons[1]);
    expect(() => resolveTarget(document, { role: "button", name: "Nope" })).toThrow(/ui\/query/);
  });
});

describe("click and type", () => {
  it("types through React's onChange and clicks the real handler", async () => {
    const onSave = vi.fn();
    render(<Editor onSave={onSave} />);
    await act(async () => {
      await typeIntoTarget(document, { role: "field", name: "Album artist" }, "Various Artists",
        { replace: true, charMs: 0, moveMs: 0 }, NO_CURSOR);
    });
    expect((resolveTarget(document, { role: "field", name: "Album artist" }) as HTMLInputElement).value).toBe("Various Artists");
    await act(async () => {
      await clickTarget(document, { role: "button", name: "Save Changes" }, 0, NO_CURSOR);
    });
    expect(onSave).toHaveBeenCalledWith("Various Artists");
  });

  it("refuses disabled targets, non-fields and protected regions", async () => {
    render(<Editor onSave={() => {}} />);
    await expect(clickTarget(document, { role: "button", name: "Disabled one" }, 0, NO_CURSOR)).rejects.toThrow(/disabled/);
    await expect(typeIntoTarget(document, { role: "button", name: "Save Changes" }, "x",
      { replace: false, charMs: 0, moveMs: 0 }, NO_CURSOR)).rejects.toThrow(/not a text field/);
    await expect(clickTarget(document, { role: "button", name: "Allow and enable" }, 0, NO_CURSOR))
      .rejects.toThrow(/only the user may operate/);
  });

  it("marks protected matches in a query instead of hiding them", () => {
    render(<Editor onSave={() => {}} />);
    const result = queryTargets(document, { role: "button" }, 50);
    const allow = result.matches.find((m) => m.name === "Allow and enable");
    expect(allow?.protected).toBe(true);
    expect(result.matches.find((m) => m.name === "Save Changes")?.protected).toBe(false);
    expect(result.viewport.devicePixelRatio).toBeGreaterThan(0);
  });
});

describe("images", () => {
  function setLoad(img: HTMLImageElement, complete: boolean, naturalWidth: number) {
    Object.defineProperty(img, "complete", { configurable: true, get: () => complete });
    Object.defineProperty(img, "naturalWidth", { configurable: true, get: () => naturalWidth });
    Object.defineProperty(img, "naturalHeight", { configurable: true, get: () => naturalWidth });
  }

  it("lists pictures, hidden ones too, with their load state and surface", () => {
    render(
      <div>
        <div className="queue-context-cover"><img alt="" src="https://x.test/logo.svg" hidden data-testid="banner" /></div>
        <div className="row"><img alt="KEXP" src="https://x.test/logo.svg" data-testid="row" /></div>
        <div className="other"><img alt="" src="https://y.test/a.png" /></div>
        <button>Play</button>
      </div>,
    );
    const banner = document.querySelector<HTMLImageElement>('[data-testid="banner"]')!;
    const row = document.querySelector<HTMLImageElement>('[data-testid="row"]')!;
    setLoad(banner, true, 0);
    setLoad(row, true, 65);

    const result = queryTargets(document, { role: "image", src: "X.TEST/logo" }, 20);
    expect(result.total).toBe(2);
    const [r, b] = result.matches; // the one that shows first
    expect(b).toMatchObject({ role: "image", hidden: true, image: { state: "failed", container: "queue-context-cover", src: "https://x.test/logo.svg" } });
    expect(r).toMatchObject({ role: "image", name: "KEXP", hidden: false, image: { state: "loaded", naturalWidth: 65 } });
  });

  it("lists the pictures that show first, and narrows by surface, state and visibility", () => {
    render(
      <div>
        <div className="home-card"><img alt="" src="https://x.test/home.png" hidden data-testid="home" /></div>
        <div className="queue-context-cover"><img alt="" src="https://x.test/cover.png" data-testid="cover" /></div>
        <div className="queue-item-art-wrapper"><img alt="" src="https://x.test/thumb.png" data-testid="thumb" /></div>
        <div className="pvh-banner" aria-hidden="true"><img alt="" src="https://x.test/banner.png" data-testid="banner" /></div>
      </div>,
    );
    const img = (id: string) => document.querySelector<HTMLImageElement>(`[data-testid="${id}"]`)!;
    setLoad(img("home"), true, 10);
    setLoad(img("cover"), true, 0);
    setLoad(img("thumb"), true, 36);
    setLoad(img("banner"), true, 0);
    const ids = (target: Parameters<typeof findTargets>[1]) => findTargets(document, target).map((el) => el.getAttribute("data-testid"));

    // Shown before hidden, document order within each.
    // A decorative picture (aria-hidden) still shows.
    expect(ids({ role: "image" })).toEqual(["cover", "thumb", "banner", "home"]);
    expect(ids({ role: "image", visible: true })).toEqual(["cover", "thumb", "banner"]);
    expect(ids({ role: "image", visible: false })).toEqual(["home"]);
    // The parent's classes name the surface, case ignored.
    expect(ids({ role: "image", container: "Queue-Context" })).toEqual(["cover"]);
    expect(ids({ role: "image", container: "queue" })).toEqual(["cover", "thumb"]);
    // Broken ones by state.
    expect(ids({ role: "image", state: "failed" })).toEqual(["cover", "banner"]);
    expect(findTargets(document, { role: "image", container: "pvh-banner" }).map(describeElement)[0].hidden).toBe(false);
    expect(ids({ role: "image", state: "loaded", container: "queue" })).toEqual(["thumb"]);
  });

  it("keeps pictures out of any, so a click never lands on one by role", () => {
    render(<div><img alt="Play" src="a.png" /><button>Play</button></div>);
    expect(findTargets(document, { role: "any", name: "Play" }).map((el) => el.tagName)).toEqual(["BUTTON"]);
  });

  it("shortens a long data: source", () => {
    render(<img alt="" src={`data:image/png;base64,${"A".repeat(5000)}`} />);
    const src = queryTargets(document, { role: "image" }, 5).matches[0].image!.src;
    expect(src.length).toBeLessThan(340);
    expect(src).toMatch(/chars\)$/);
  });
});

describe("keys", () => {
  it("delivers a chord to the focused element", () => {
    render(<Editor onSave={() => {}} />);
    const seen: string[] = [];
    window.addEventListener("keydown", (e) => seen.push(`${e.metaKey ? "Meta+" : ""}${e.key}`), { once: true });
    pressKeys(document, parseKeyCombo("Mod+K", true));
    expect(seen).toEqual(["Meta+k"]);
  });

  it("refuses a key while focus is inside a protected region", () => {
    render(<Editor onSave={() => {}} />);
    (resolveTarget(document, { role: "button", name: "Allow and enable" }) as HTMLButtonElement).focus();
    expect(() => pressKeys(document, parseKeyCombo("Enter", true))).toThrow(/only the user may operate/);
  });
});
