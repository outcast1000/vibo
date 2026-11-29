import { describe, expect, it } from "vitest";
import { CAPTION_CLICK_SLOP_PX, isSecondClick, movedPastSlop } from "../utils/captionClicks";

describe("caption double-click detection", () => {
  const first = { time: 1000, x: 200, y: 20 };

  it("needs a first click", () => {
    expect(isSecondClick(null, first, 500)).toBe(false);
  });

  it("counts a second click inside the user's interval", () => {
    expect(isSecondClick(first, { time: 1400, x: 200, y: 20 }, 500)).toBe(true);
    expect(isSecondClick(first, { time: 1500, x: 200, y: 20 }, 500)).toBe(true);
  });

  it("follows a slower system double-click speed", () => {
    const late = { time: 1700, x: 200, y: 20 };
    expect(isSecondClick(first, late, 500)).toBe(false);
    expect(isSecondClick(first, late, 800)).toBe(true);
  });

  it("refuses a click that landed elsewhere", () => {
    expect(isSecondClick(first, { time: 1200, x: 200 + CAPTION_CLICK_SLOP_PX, y: 20 }, 500)).toBe(true);
    expect(isSecondClick(first, { time: 1200, x: 200 + CAPTION_CLICK_SLOP_PX + 1, y: 20 }, 500)).toBe(false);
    expect(isSecondClick(first, { time: 1200, x: 200, y: 20 - CAPTION_CLICK_SLOP_PX - 1 }, 500)).toBe(false);
  });

  it("refuses a press timed before the first click ended", () => {
    // The first click's time moves to the end of its drag, which can be later than a quick second press.
    expect(isSecondClick({ ...first, time: 1300 }, { time: 1250, x: 200, y: 20 }, 500)).toBe(false);
  });

  it("measures pointer movement on either axis", () => {
    expect(movedPastSlop({ x: 0, y: 0 }, { x: 4, y: -4 })).toBe(false);
    expect(movedPastSlop({ x: 0, y: 0 }, { x: 0, y: 5 })).toBe(true);
  });
});
