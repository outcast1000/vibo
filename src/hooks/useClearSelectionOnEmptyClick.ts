import { useEffect, type RefObject } from "react";
import { useLatestRef } from "./useLatestRef";

/**
 * What a press on is never "empty space": a row (or a card), a control, a
 * text field, a dialog — anything a click does something to. `role="option"`
 * covers every listbox row, including the "Not in library" rows (which are
 * `aria-disabled` options); the other roles cover plugin trees, grids,
 * switches and sliders that can share a list's scroll pane; `[tabindex]` any
 * other focusable widget — except a list's own focusable container (a
 * listbox, the queue panel), whose blank area is exactly the empty space.
 */
const NOT_EMPTY =
  'button, a, input, textarea, select, label, summary, [role="button"], [role="option"], ' +
  '[role="menuitem"], [role="tab"], [role="treeitem"], [role="row"], [role="gridcell"], ' +
  '[role="link"], [role="switch"], [role="slider"], [role="checkbox"], [role="radio"], ' +
  '[contenteditable], [draggable="true"], [role="dialog"], .ds-modal-overlay';

/** Focusable elements count as controls, but a list's own focusable container doesn't. */
function isFocusableControl(target: Element): boolean {
  const el = target.closest("[tabindex]");
  return !!el && el.getAttribute("role") !== "listbox" && !el.classList.contains("queue-panel");
}

function isScrollable(el: Element): boolean {
  const { overflowY } = getComputedStyle(el);
  return overflowY === "auto" || overflowY === "scroll";
}

/** The element whose blank area counts as the list's: its nearest scroller (or itself). */
export function findListRegion(list: Element): Element {
  for (let el: Element | null = list; el && el !== document.body; el = el.parentElement) {
    if (isScrollable(el)) return el;
  }
  return list;
}

/**
 * Whether a mousedown landed on a list's empty space: a plain left press or a
 * right press (as in Explorer, right-clicking the background drops the
 * selection too) inside `region`, on none of `rowSelector` / the
 * always-excluded controls, and not on a scrollbar (a press there targets the
 * scroller itself, past its client box). A modified left press is a selection
 * gesture still in progress, so it is left alone.
 */
export function isEmptySpacePress(e: MouseEvent, region: Element, rowSelector: string): boolean {
  if (e.button === 0) {
    if (e.shiftKey || e.metaKey || e.ctrlKey || e.altKey) return false;
  } else if (e.button !== 2) {
    return false;
  }
  const target = e.target;
  if (!(target instanceof Element) || !region.contains(target)) return false;
  if (target.closest(rowSelector ? `${rowSelector}, ${NOT_EMPTY}` : NOT_EMPTY)) return false;
  // A focusable widget inside the pane (not the pane itself, which may be
  // focusable for its own keyboard handling).
  const focusable = target.closest("[tabindex]");
  if (focusable && focusable !== region && region.contains(focusable) && isFocusableControl(target)) return false;
  if (target instanceof HTMLElement && isScrollable(target)) {
    const rect = target.getBoundingClientRect();
    const x = e.clientX - rect.left - target.clientLeft;
    const y = e.clientY - rect.top - target.clientTop;
    if (x >= target.clientWidth || y >= target.clientHeight) return false;
  }
  return true;
}

/**
 * Clears a list's selection when the user clicks (or right-clicks) the empty
 * space around its rows — below the last row, the list's padding, the
 * scroller it sits in — like a file manager. The region is the list's nearest scroller, looked up at
 * press time, since a short list leaves its blank area to the parent's scroll
 * pane rather than to itself. Listens on the document in capture phase, so a
 * handler that stops propagation (row hover actions do) can't hide a press.
 */
export function useClearSelectionOnEmptyClick(
  listRef: RefObject<Element | null>,
  options: { rowSelector: string; hasSelection: boolean; onClear: () => void },
): void {
  const { rowSelector, hasSelection } = options;
  const onClearRef = useLatestRef(options.onClear);
  useEffect(() => {
    if (!hasSelection) return;
    function onMouseDown(e: MouseEvent) {
      const list = listRef.current;
      if (!list || !list.isConnected) return;
      if (isEmptySpacePress(e, findListRegion(list), rowSelector)) onClearRef.current();
    }
    document.addEventListener("mousedown", onMouseDown, true);
    return () => document.removeEventListener("mousedown", onMouseDown, true);
  }, [listRef, rowSelector, hasSelection, onClearRef]);
}
