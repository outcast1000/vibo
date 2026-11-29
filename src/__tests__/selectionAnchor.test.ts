import { describe, it, expect } from "vitest";
import { computeSelection, nextSelectionAnchor, listOnlyGrew, selectionSurvives } from "../utils/rowSelection";

// Drives a click sequence the way every list surface does: compute the
// selection from the current anchor, then move the anchor by the shared rule.
function clicks(keys: string[], seq: Array<{ i: number; shift?: boolean; meta?: boolean }>) {
  let sel = new Set<string>();
  let anchor: number | null = null;
  for (const c of seq) {
    sel = computeSelection(sel, c.i, keys, anchor, !!c.meta, !!c.shift);
    anchor = nextSelectionAnchor(anchor, c.i, !!c.shift);
  }
  return { sel: [...sel].sort(), anchor };
}

const keys = ["a", "b", "c", "d", "e", "f", "g", "h", "i"];

describe("Shift anchor", () => {
  it("a second Shift-click re-ranges from the first click, not from the last Shift-click", () => {
    // click c, Shift-click h → c..h; Shift-click e → c..e (was e..h)
    const r = clicks(keys, [{ i: 2 }, { i: 7, shift: true }, { i: 4, shift: true }]);
    expect(r.sel).toEqual(["c", "d", "e"]);
    expect(r.anchor).toBe(2);
  });

  it("Shift-click to the other side of the anchor flips the range around it", () => {
    const r = clicks(keys, [{ i: 4 }, { i: 7, shift: true }, { i: 1, shift: true }]);
    expect(r.sel).toEqual(["b", "c", "d", "e"]);
  });

  it("a Cmd/Ctrl-click moves the anchor (Finder)", () => {
    const r = clicks(keys, [{ i: 1 }, { i: 5, meta: true }, { i: 7, shift: true }]);
    expect(r.anchor).toBe(5);
    expect(r.sel).toEqual(["f", "g", "h"]);
  });

  it("Cmd+Shift adds the range from the anchor to what is already selected", () => {
    const r = clicks(keys, [{ i: 0 }, { i: 4, meta: true }, { i: 6, shift: true, meta: true }]);
    expect(r.sel).toEqual(["a", "e", "f", "g"]);
    expect(r.anchor).toBe(4);
  });

  it("with no anchor yet a Shift range starts at the top, and keeps that start", () => {
    const r = clicks(keys, [{ i: 3, shift: true }, { i: 1, shift: true }]);
    expect(r.sel).toEqual(["a", "b"]);
    expect(r.anchor).toBe(0);
  });
});

describe("listOnlyGrew", () => {
  it("is true for the same list and for a page appended at the end", () => {
    expect(listOnlyGrew([1, 2, 3], [1, 2, 3])).toBe(true);
    expect(listOnlyGrew([1, 2, 3], [1, 2, 3, 4, 5])).toBe(true);
    expect(listOnlyGrew([], [1])).toBe(true);
  });

  it("is false for a filter, a reorder, a removal or an insert above", () => {
    expect(listOnlyGrew([1, 2, 3], [1, 2])).toBe(false);
    expect(listOnlyGrew([1, 2, 3], [1, 3, 2])).toBe(false);
    expect(listOnlyGrew([1, 2, 3], [0, 1, 2, 3])).toBe(false);
    expect(listOnlyGrew([1, 2, 3], [1, 3, 4])).toBe(false);
  });

  it("handles null ids (rows can legitimately carry one)", () => {
    expect(listOnlyGrew([null, 2], [null, 2, 3])).toBe(true);
    expect(listOnlyGrew([null, 2], [2, null])).toBe(false);
  });
});

describe("selectionSurvives (queue)", () => {
  const prev = ["q:1", "q:2", "q:3", "q:4"];

  it("keeps a selection when entries are appended (auto-continue)", () => {
    expect(selectionSurvives(prev, [...prev, "q:5"], [1, 2])).toBe(true);
  });

  it("keeps a selection when something below it is removed", () => {
    expect(selectionSurvives(prev, ["q:1", "q:2", "q:3"], [0, 1])).toBe(true);
  });

  it("drops it when an entry above it is removed or inserted (indices shift)", () => {
    expect(selectionSurvives(prev, ["q:2", "q:3", "q:4"], [1])).toBe(false);
    expect(selectionSurvives(prev, ["q:9", ...prev], [1])).toBe(false);
  });

  it("drops it when a selected entry itself is removed or moved", () => {
    expect(selectionSurvives(prev, ["q:1", "q:3", "q:4"], [1])).toBe(false);
    expect(selectionSurvives(prev, ["q:1", "q:3", "q:2", "q:4"], [2])).toBe(false);
  });
});
