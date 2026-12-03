import { afterEach, describe, it, expect, vi } from "vitest";
import { cleanup, render, fireEvent } from "@testing-library/react";
import { useRef, useState } from "react";
import { useListKeyboardNav } from "../hooks/useListKeyboardNav";

afterEach(cleanup);

const KEYS = ["a", "b", "c", "d", "e"];

function Harness({ onEnter, startIndex }: { onEnter?: (i: number) => void; startIndex?: number }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const anchorRef = useRef<number | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const nav = useListKeyboardNav<string>(containerRef, null, anchorRef, {
    rowSelector: ".row", keys: KEYS, setSelected,
    startIndex: startIndex === undefined ? undefined : () => startIndex, onEnter,
  });
  return (
    <div>
      <div ref={containerRef} data-testid="list" tabIndex={-1} onKeyDown={nav.onKeyDown} onMouseDownCapture={nav.onMouseDownCapture}>
        <button data-testid="toolbar">Play</button>
        {KEYS.map(k => <div key={k} className="row" data-testid={`row-${k}`}>{k}</div>)}
      </div>
      <output data-testid="sel">{[...selected].sort().join(",")}</output>
    </div>
  );
}

function press(list: HTMLElement, key: string, init: KeyboardEventInit = {}) {
  return fireEvent.keyDown(list, { key, ...init });
}

// jsdom has no scrollIntoView.
Element.prototype.scrollIntoView = vi.fn();

describe("useListKeyboardNav", () => {
  it("moves the selection from the clicked row and extends it with Shift", () => {
    const { getByTestId } = render(<Harness />);
    const list = getByTestId("list");
    fireEvent.mouseDown(getByTestId("row-b"));
    press(list, "ArrowDown");
    expect(getByTestId("sel").textContent).toBe("c");
    press(list, "ArrowDown", { shiftKey: true });
    press(list, "ArrowDown", { shiftKey: true });
    expect(getByTestId("sel").textContent).toBe("c,d,e");
    press(list, "Home");
    expect(getByTestId("sel").textContent).toBe("a");
    press(list, "End");
    expect(getByTestId("sel").textContent).toBe("e");
  });

  it("lands the first press on the start row, and Enter acts on the cursor", () => {
    const onEnter = vi.fn();
    const { getByTestId } = render(<Harness onEnter={onEnter} startIndex={3} />);
    const list = getByTestId("list");
    fireEvent.mouseDown(list); // blank area of the list: keys are the list's
    press(list, "ArrowDown");
    expect(getByTestId("sel").textContent).toBe("d");
    press(list, "Enter");
    expect(onEnter).toHaveBeenCalledWith(3);
  });

  it("leaves the keys alone after a click on a control, and prevents default only when it acts", () => {
    const { getByTestId } = render(<Harness />);
    const list = getByTestId("list");
    fireEvent.mouseDown(getByTestId("toolbar"));
    const notHandled = press(list, "ArrowDown");
    expect(notHandled).toBe(true); // fireEvent returns !defaultPrevented
    expect(getByTestId("sel").textContent).toBe("");
    fireEvent.mouseDown(getByTestId("row-a"));
    expect(press(list, "ArrowDown")).toBe(false);
    expect(press(list, "ArrowLeft")).toBe(true); // not a grid: ←/→ stay the window's
  });
});
