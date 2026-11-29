// The single multi-select algorithm shared by every track-row surface
// (library table + list, playlist detail, plugin views, history, queue).
// Generic over the row key type K: string for key/id-based lists, number for
// the index-keyed queue. Callers pass the ordered array of row keys; selection
// state itself stays owned by the parent view.
//
// Behavior (mirrors the historical per-surface copies exactly):
//   shift            -> range from lastIndex..clickedIndex (replaces selection)
//   shift + meta     -> that range unioned into the current selection
//   meta             -> toggle the clicked key in/out
//   plain            -> select only the clicked key
export function computeSelection<K>(
  current: Set<K>,
  clickedIndex: number,
  keys: K[],
  lastIndex: number | null,
  meta: boolean,
  shift: boolean,
): Set<K> {
  if (shift) {
    const start = lastIndex ?? 0;
    const lo = Math.min(start, clickedIndex);
    const hi = Math.max(start, clickedIndex);
    const range = new Set(keys.slice(lo, hi + 1));
    if (meta) {
      const merged = new Set(current);
      for (const k of range) merged.add(k);
      return merged;
    }
    return range;
  }
  if (meta) {
    const next = new Set(current);
    const k = keys[clickedIndex];
    if (next.has(k)) next.delete(k); else next.add(k);
    return next;
  }
  return new Set([keys[clickedIndex]]);
}

/**
 * The anchor (the "last clicked" index a Shift range is measured from) after a
 * click. A Shift-click keeps it, as in Finder / Music / Explorer: click 2,
 * Shift-click 8 → 2–8, Shift-click 5 → 2–5. Moving the anchor on every
 * Shift-click turned that second range into 5–8. With no anchor yet, a Shift
 * range starts at the top (see `computeSelection`), so that is the anchor it
 * keeps. Plain and Cmd/Ctrl clicks set it to the clicked row.
 */
export function nextSelectionAnchor(prev: number | null, clickedIndex: number, shift: boolean): number {
  if (shift) return prev ?? 0;
  return clickedIndex;
}

/**
 * Did the list only grow at the end (the next page of a paged list loaded),
 * with every existing row still in the same place? Then a selection — and its
 * anchor, which is an index — still means what it did and must survive.
 * Anything else (filter, sort, removal, insert above) is a different list.
 * An identical list counts as grown (nothing moved).
 */
export function listOnlyGrew<K>(prev: readonly K[], next: readonly K[]): boolean {
  if (next.length < prev.length) return false;
  for (let i = 0; i < prev.length; i++) {
    if (prev[i] !== next[i]) return false;
  }
  return true;
}

/**
 * For an index-keyed selection (the queue): after the list changed from
 * `prev` to `next`, does every selected index still hold the same entry?
 * Then the selection still names the same songs and can stay.
 */
export function selectionSurvives<K>(prev: readonly K[], next: readonly K[], indices: Iterable<number>): boolean {
  for (const i of indices) {
    if (i < 0 || i >= prev.length || i >= next.length || prev[i] !== next[i]) return false;
  }
  return true;
}

/** The index-keyed specialization (the queue's Set<number> of row indices):
 *  the row keys ARE 0..N, so callers don't pass a keys array — it's generated
 *  up to the highest index the click can touch. Behavior matches the generic
 *  exactly; this replaces the private copy QueuePanel used to carry. */
export function computeIndexSelection(
  current: Set<number>,
  clickedIndex: number,
  lastIndex: number | null,
  meta: boolean,
  shift: boolean,
): Set<number> {
  const hi = Math.max(clickedIndex, lastIndex ?? 0);
  const keys = Array.from({ length: hi + 1 }, (_, i) => i);
  return computeSelection(current, clickedIndex, keys, lastIndex, meta, shift);
}
