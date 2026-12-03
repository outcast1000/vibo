import { useLayoutEffect, useRef, type RefObject } from "react";
import { carrySelection, computeSelection } from "../utils/rowSelection";

/** Presses on these keep their own keys: the arrows stay the window's then. */
const CONTROL = "button, a, input, textarea, select, [contenteditable]";

export interface ListKeyboardNavOptions<K> {
  /** Matches the rows (or cards), in the same order as `keys`. */
  rowSelector: string;
  keys: readonly K[];
  setSelected: (next: Set<K>) => void;
  /**
   * What a row *is*, for keeping the cursor on its row when the list changes
   * (a sort, a removal). Defaults to `keys`; the queue, whose keys are
   * indices, passes its entry keys.
   */
  identities?: readonly unknown[];
  /** Changing it starts the cursor over (another tab, another view mode). */
  listId?: string;
  /** Tiles: ←/→ step one card, ↑/↓ a whole row. */
  grid?: boolean;
  /** Off while the list can't be seen (a collapsed queue). */
  enabled?: boolean;
  /** Where the first press lands when there is no cursor yet (default 0). */
  startIndex?: () => number;
  /** Enter on the cursor row: play or open it. */
  onEnter?: (index: number) => void;
}

/** How many cards share the first card's row in a tile grid. */
function gridColumns(rows: HTMLElement[]): number {
  if (rows.length === 0) return 1;
  const top = rows[0].offsetTop;
  let n = 0;
  while (n < rows.length && rows[n].offsetTop === top) n++;
  return Math.max(1, n);
}

/**
 * Arrow-key navigation for a list whose rows aren't a listbox (the queue,
 * playlist detail, the Library's list / tile modes and its artist / album /
 * tag tables), as in Explorer: ↑/↓ move the selection to the next row, Shift
 * extends it from the anchor, Home / End jump, Enter plays or opens the
 * cursor row; in tiles ←/→ step one card and ↑/↓ a row.
 *
 * `containerRef` is the element that holds focus (give it `tabIndex={-1}`);
 * `areaRef`, when given, is the part of it where a press makes the keys the
 * list's (the queue's rows, not its header); `anchorRef` is the list's Shift
 * anchor, the same ref its click handler uses. The refs are arguments, not
 * options, and the hook returns only functions, so nothing reads a ref while
 * rendering.
 *
 * The keys are the list's only while its container has focus **and** the last
 * press in it landed on the list itself, not on a control: WebKit never
 * focuses a clicked `<button>`, so a click on a toolbar button also leaves
 * focus on the container, and the arrows must stay the window's volume / seek
 * keys then. Handled keys are preventDefault-ed, which is what keeps the
 * window's shortcuts off them (`widgetHandledKey`). A press on a row moves the
 * cursor there, so the keys continue from the row clicked; a list change keeps
 * the cursor on its row (`carrySelection`), or drops it when the row is gone.
 */
export function useListKeyboardNav<K>(
  containerRef: RefObject<HTMLElement | null>,
  areaRef: RefObject<HTMLElement | null> | null,
  anchorRef: RefObject<number | null>,
  opts: ListKeyboardNavOptions<K>,
) {
  const cursorRef = useRef<number | null>(null);
  const ownsKeysRef = useRef(false);

  const identities = opts.identities ?? opts.keys;
  const prevIdentitiesRef = useRef<readonly unknown[] | null>(null);
  const listIdRef = useRef(opts.listId);
  useLayoutEffect(() => {
    if (listIdRef.current !== opts.listId) {
      listIdRef.current = opts.listId;
      cursorRef.current = null;
    } else if (prevIdentitiesRef.current && prevIdentitiesRef.current !== identities) {
      cursorRef.current = carrySelection(prevIdentitiesRef.current, identities, new Set(), { cursor: cursorRef.current }).indices.cursor;
    }
    prevIdentitiesRef.current = identities;
  }, [identities, opts.listId]);

  function rowsOf(container: HTMLElement): HTMLElement[] {
    return Array.from(container.querySelectorAll<HTMLElement>(opts.rowSelector));
  }

  function onMouseDownCapture(e: React.MouseEvent) {
    const container = containerRef.current;
    const area = areaRef?.current ?? container;
    const target = e.target as Element | null;
    ownsKeysRef.current = !!area && !!target && area.contains(target) && !target.closest(CONTROL);
    const row = target?.closest(opts.rowSelector);
    if (container && row) {
      const index = rowsOf(container).indexOf(row as HTMLElement);
      if (index >= 0) cursorRef.current = index;
    }
  }

  function move(next: number, extend: boolean, rows: HTMLElement[]) {
    const { keys, setSelected } = opts;
    cursorRef.current = next;
    if (extend) {
      const anchor = anchorRef.current ?? next;
      anchorRef.current = anchor;
      setSelected(computeSelection(new Set<K>(), next, keys as K[], anchor, false, true));
    } else {
      setSelected(new Set([keys[next]]));
      anchorRef.current = next;
    }
    rows[next]?.scrollIntoView({ block: "nearest" });
  }

  function onKeyDown(e: React.KeyboardEvent) {
    const container = containerRef.current;
    const n = opts.keys.length;
    if (opts.enabled === false || !ownsKeysRef.current || !container || e.target !== container) return;
    if (e.metaKey || e.ctrlKey || e.altKey || n === 0) return;
    const rows = rowsOf(container);
    const step = opts.grid ? gridColumns(rows) : 1;
    const from = cursorRef.current !== null && cursorRef.current < n ? cursorRef.current : null;
    // With no cursor yet the first press lands on the start row instead of
    // stepping past it.
    const start = Math.max(0, Math.min(opts.startIndex?.() ?? 0, n - 1));
    const clamp = (i: number) => Math.max(0, Math.min(i, n - 1));
    let next: number | null = null;
    switch (e.key) {
      case "ArrowDown": next = from === null ? start : clamp(from + step); break;
      case "ArrowUp": next = from === null ? start : clamp(from - step); break;
      case "ArrowRight": if (opts.grid) next = from === null ? start : clamp(from + 1); break;
      case "ArrowLeft": if (opts.grid) next = from === null ? start : clamp(from - 1); break;
      case "Home": next = 0; break;
      case "End": next = n - 1; break;
      case "Enter":
        if (from !== null && !e.shiftKey && opts.onEnter) {
          e.preventDefault();
          opts.onEnter(from);
        }
        return;
    }
    if (next === null) return;
    e.preventDefault();
    move(next, e.shiftKey, rows);
  }

  /** Forget the cursor (Escape, an empty-space click). */
  function resetCursor() {
    cursorRef.current = null;
  }

  return { onKeyDown, onMouseDownCapture, resetCursor };
}
