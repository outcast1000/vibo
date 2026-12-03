/**
 * The lists that own their keys while focused: the queue panel and every
 * listbox (the Library table, plugin track lists). Window-level list
 * shortcuts (Cmd/Ctrl+A, Escape) give way to them.
 */
const FOCUSED_LIST = '.queue-panel, [role="listbox"]';

/**
 * Whether a window-level list shortcut belongs to another list: focus is
 * inside a queue panel or listbox that isn't (inside) `ownRoot`. With focus
 * anywhere else — the page, a button — every list on screen still handles it,
 * as before. Without this, Cmd+A with the queue focused selected the whole
 * queue *and* the whole playlist behind it.
 */
export function keyBelongsToAnotherList(e: KeyboardEvent, ownRoot: Element | null): boolean {
  const target = e.target instanceof Element ? e.target : null;
  const focusedList = target?.closest(FOCUSED_LIST);
  if (!focusedList) return false;
  return !ownRoot || !(ownRoot === focusedList || ownRoot.contains(focusedList) || focusedList.contains(ownRoot));
}
