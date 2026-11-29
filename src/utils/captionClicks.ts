/**
 * Double-click detection for the macOS caption bar (see CaptionBar →
 * `useMacCaptionClicks` for why the app counts the clicks itself). Pure, so the
 * timing and distance rules are testable without a window.
 */

/** A press on the caption bar: when (ms, `performance.now()` clock) and where (screen px). */
export interface CaptionPress {
  time: number;
  x: number;
  y: number;
}

/** How far the pointer may move and still be "the same spot" — between the two clicks, and during the second. */
export const CAPTION_CLICK_SLOP_PX = 4;

/** Used until the system's double-click speed has been read. */
export const DEFAULT_DOUBLE_CLICK_MS = 500;

export type CaptionDoubleClickAction = "zoom" | "minimize" | "none";

export interface CaptionDoubleClickSettings {
  action: CaptionDoubleClickAction;
  intervalMs: number;
}

/** True when `b` is more than the slop away from `a` on either axis. */
export function movedPastSlop(a: { x: number; y: number }, b: { x: number; y: number }): boolean {
  return Math.abs(b.x - a.x) > CAPTION_CLICK_SLOP_PX || Math.abs(b.y - a.y) > CAPTION_CLICK_SLOP_PX;
}

/**
 * Is `press` the second click of a double click? `previous.time` is when the
 * first click *ended* (its mouse-up, or the drag it started) when that is
 * known, else its mouse-down — so a first click held a little doesn't use up
 * the interval.
 */
export function isSecondClick(previous: CaptionPress | null, press: CaptionPress, intervalMs: number): boolean {
  if (!previous) return false;
  const gap = press.time - previous.time;
  return gap >= 0 && gap <= intervalMs && !movedPastSlop(previous, press);
}
