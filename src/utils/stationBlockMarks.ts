// What a station timeline block has room for (components/StationTimeline.tsx).
// A block is as wide as the time its title was heard, so a short one can't
// hold everything: the marks are kept in a fixed order of importance and the
// rest dropped, whole — never clipped mid-icon.
//
// Order (issue #170): the song / not-a-song mark, then the heart, then the
// library badge, then the text. Widths below mirror StationTimeline.css.

/** Horizontal padding inside a block, both sides together, plus the gap to
 *  the next block (a transparent border inside the block's width). */
const PAD_PX = 14;
/** The song / not-a-song mark (or the live dot standing in for it). */
const MARK_PX = 13;
/** The heart button, plus the space before it. */
const HEART_PX = 20 + 4;
/** The library badge, plus the space before it. */
const LIBRARY_PX = 16 + 3;
/** The least text worth showing (a few letters and an ellipsis), plus the
 *  space before it. */
const LABEL_PX = 30 + 6;

/** What a block would show with room for everything. */
export interface BlockContent {
  /** The title names a song (an ad, a show's name, a jingle doesn't). */
  song: boolean;
  /** The song's heart: filled when liked, an outline on hover when it has no
   *  rating, none when disliked (that is changed from the menu). Ignored for
   *  text that isn't a song. */
  heart: "liked" | "hover" | null;
  /** The song is in the library. Ignored for text that isn't a song. */
  inLibrary: boolean;
}

/** What it shows at this width. */
export interface BlockMarks {
  mark: boolean;
  heart: "liked" | "hover" | null;
  library: boolean;
  label: boolean;
}

const NOTHING: BlockMarks = { mark: false, heart: null, library: false, label: false };

/**
 * Which marks fit a block `widthPx` wide, in priority order: what has no room
 * takes everything after it out too. A mark the block doesn't have (no heart
 * on a disliked song) leaves its room to the next. A hover heart
 * keeps its room while hidden, so pointing at a block never moves its text.
 * Text that isn't a song never gets a heart or a library badge.
 */
export function fitBlockMarks(widthPx: number, content: BlockContent): BlockMarks {
  let room = widthPx - PAD_PX - MARK_PX;
  if (!(room >= 0)) return NOTHING;
  // Strictly in order: once something doesn't fit, nothing after it is shown,
  // so a narrow block never has a library badge but no heart.
  let full = false;
  const take = (px: number) => {
    if (full || room < px) { full = true; return false; }
    room -= px;
    return true;
  };
  const heart = content.song && content.heart && take(HEART_PX) ? content.heart : null;
  const library = content.song && content.inLibrary && take(LIBRARY_PX);
  const label = take(LABEL_PX);
  return { mark: true, heart, library, label };
}

/** The bar's width when it can't be measured yet (a test, the first frame):
 *  about the windowed bar's. */
export const FALLBACK_BAR_PX = 600;
