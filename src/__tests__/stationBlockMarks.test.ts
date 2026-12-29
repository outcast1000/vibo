import { describe, it, expect } from "vitest";
import { fitBlockMarks, type BlockContent } from "../utils/stationBlockMarks";

const likedInLibrary: BlockContent = { song: true, heart: "liked", inLibrary: true };

describe("fitBlockMarks", () => {
  it("shows everything in a wide block", () => {
    expect(fitBlockMarks(300, likedInLibrary)).toEqual({ mark: true, heart: "liked", library: true, label: true });
  });

  it("drops the text first, then the library badge, then the heart, then the mark", () => {
    const seen = [400, 100, 70, 60, 30, 20].map((w) => fitBlockMarks(w, likedInLibrary));
    expect(seen.map((m) => [m.mark, m.heart !== null, m.library, m.label])).toEqual([
      [true, true, true, true],
      [true, true, true, false],
      [true, true, true, false],
      [true, true, false, false],
      [true, false, false, false],
      [false, false, false, false],
    ]);
  });

  it("only ever drops lower-priority marks before higher ones", () => {
    let last = fitBlockMarks(1000, likedInLibrary);
    for (let w = 999; w >= 0; w--) {
      const m = fitBlockMarks(w, likedInLibrary);
      // Narrowing never brings something back.
      expect(!m.mark || last.mark).toBe(true);
      expect(!m.heart || !!last.heart).toBe(true);
      expect(!m.library || last.library).toBe(true);
      expect(!m.label || last.label).toBe(true);
      // Something lower in the order is only shown with everything above it.
      if (m.label) expect(m.library && !!m.heart && m.mark).toBe(true);
      if (m.library) expect(!!m.heart && m.mark).toBe(true);
      if (m.heart) expect(m.mark).toBe(true);
      last = m;
    }
  });

  it("keeps the hover heart's room, so pointing at a block never moves its text", () => {
    const hover = fitBlockMarks(100, { song: true, heart: "hover", inLibrary: false });
    const liked = fitBlockMarks(100, { song: true, heart: "liked", inLibrary: false });
    expect(hover.heart).toBe("hover");
    expect(hover.label).toBe(liked.label);
  });

  it("gives the room to the text when there is no heart or badge", () => {
    expect(fitBlockMarks(70, { song: true, heart: null, inLibrary: false }).label).toBe(true);
    expect(fitBlockMarks(70, likedInLibrary).label).toBe(false);
  });

  it("never gives text that isn't a song a heart or a library badge", () => {
    const m = fitBlockMarks(500, { song: false, heart: "liked", inLibrary: true });
    expect(m).toEqual({ mark: true, heart: null, library: false, label: true });
  });

  it("shows nothing in a block with no width to speak of", () => {
    expect(fitBlockMarks(0, likedInLibrary).mark).toBe(false);
    expect(fitBlockMarks(Number.NaN, likedInLibrary).mark).toBe(false);
  });
});
