import { afterEach, describe, it, expect, vi } from "vitest";
import { cleanup, render, fireEvent } from "@testing-library/react";
import { useRef } from "react";
import { useClearSelectionOnEmptyClick } from "../hooks/useClearSelectionOnEmptyClick";

afterEach(cleanup);

function Harness({ onClear, hasSelection = true }: { onClear: () => void; hasSelection?: boolean }) {
  const listRef = useRef<HTMLDivElement>(null);
  useClearSelectionOnEmptyClick(listRef, { rowSelector: ".header", hasSelection, onClear });
  return (
    <div data-testid="pane" style={{ overflowY: "auto" }}>
      <div data-testid="outside-sibling">hero</div>
      <div ref={listRef} data-testid="list">
        <div className="header" data-testid="header">Title</div>
        <div role="option" data-testid="row"><span data-testid="row-cell">Song</span></div>
        <button data-testid="button">Play</button>
      </div>
      <div role="tree"><div role="treeitem" data-testid="treeitem">Node</div></div>
      <div tabIndex={0} data-testid="widget">custom widget</div>
    </div>
  );
}

describe("useClearSelectionOnEmptyClick", () => {
  it("clears on a press in the list's blank space and in the pane it scrolls in", () => {
    const onClear = vi.fn();
    const { getByTestId } = render(<Harness onClear={onClear} />);
    fireEvent.mouseDown(getByTestId("list"));
    fireEvent.mouseDown(getByTestId("outside-sibling"));
    expect(onClear).toHaveBeenCalledTimes(2);
  });

  it("leaves rows, controls, the header and modified presses alone", () => {
    const onClear = vi.fn();
    const { getByTestId } = render(<Harness onClear={onClear} />);
    fireEvent.mouseDown(getByTestId("row-cell"));
    fireEvent.mouseDown(getByTestId("button"));
    fireEvent.mouseDown(getByTestId("header"));
    fireEvent.mouseDown(getByTestId("list"), { metaKey: true });
    fireEvent.mouseDown(getByTestId("list"), { shiftKey: true });
    fireEvent.mouseDown(getByTestId("list"), { button: 1 });
    fireEvent.mouseDown(getByTestId("row-cell"), { button: 2 });
    // Other widgets sharing the pane: a plugin tree item, a focusable control.
    fireEvent.mouseDown(getByTestId("treeitem"));
    fireEvent.mouseDown(getByTestId("widget"));
    expect(onClear).not.toHaveBeenCalled();
  });

  it("clears on a right-click in blank space too (Explorer)", () => {
    const onClear = vi.fn();
    const { getByTestId } = render(<Harness onClear={onClear} />);
    fireEvent.mouseDown(getByTestId("list"), { button: 2 });
    expect(onClear).toHaveBeenCalledTimes(1);
  });

  it("ignores presses outside the pane and does nothing with no selection", () => {
    const onClear = vi.fn();
    const { rerender } = render(<Harness onClear={onClear} />);
    fireEvent.mouseDown(document.body);
    expect(onClear).not.toHaveBeenCalled();
    rerender(<Harness onClear={onClear} hasSelection={false} />);
    fireEvent.mouseDown(document.querySelector('[data-testid="list"]')!);
    expect(onClear).not.toHaveBeenCalled();
  });
});
