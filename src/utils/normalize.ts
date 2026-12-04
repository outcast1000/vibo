/**
 * The one JS-side normalization for comparing track/artist/album names,
 * mirroring the backend's `strip_diacritics(unicode_lower(...))` (db/mod.rs)
 * and the entity_likes key normalization (db/likes.rs `norm_segment`).
 *
 * Every in-memory metadata comparison must use this instead of bare
 * `toLowerCase()`: authoritative lookups already go through the backend (per
 * conventions "Track Matching by Metadata"), and a JS comparison that
 * normalizes LESS than the backend drifts — "Björk" from a plugin surface
 * failed to locate "Bjork" in the library, and a diacritic-variant same-song
 * queue copy missed the optimistic like patch, even though the backend
 * matched both.
 *
 * NFD + strip marks is the same decomposition the Rust side uses
 * (unicode-normalization's `is_combining_mark`); `\p{M}` is marginally
 * broader (it includes spacing/enclosing marks), which only ever makes JS
 * matching more forgiving, never less than the backend's.
 */
export function normalizeForMatch(s: string): string {
  return s.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
}

// ── Edition tags ────────────────────────────────────────────────────────────
//
// The one JS-side rule for "same recording, different edition": a port of the
// backend's `is_edition_only` / `loose_title_key` (`src-tauri/src/db/mod.rs`),
// pinned to it by the shared fixture `src-tauri/tests/fixtures/loose-title-key.json`
// (Rust: `test_loose_title_key_matches_the_shared_fixture`; TS:
// `__tests__/looseTitleKey.test.ts`). Change the two together or not at all.
// Display-only shortening (the compact mini player) is `utils/compactTitle.ts`,
// which drops more and must never feed a lookup.

/** Rust's `char::is_alphanumeric` (Alphabetic or Numeric) — negated, for stripping. */
const NOT_ALNUM = /[^\p{Alphabetic}\p{N}]/gu;
/** Rust's `BRACKET_GROUP`: a round or a square group, contents captured. */
const BRACKET_GROUP = /\(([^)]*)\)|\[([^\]]*)\]/g;
const EDITION_FILLER = new Set(["album", "track", "version", "digital", "digitally", "edition", "original"]);

/** Whether a version tag (a bracket group's inside, or a dashed suffix) names
 *  only an edition of the *same* recording — a remaster, the explicit cut, a
 *  bonus-track or album-version label, with years and filler — and nothing
 *  else. Any other word ("Live", "Demo", "Remix", "Mono", "John Peel Session",
 *  "Live / 2007 Remaster") makes it a different recording. */
export function isEditionOnly(tag: string): boolean {
  const words = tag.toLowerCase().replace(/re-master/g, "remaster").split(NOT_ALNUM).filter(Boolean);
  const isEditionWord = (w: string) => w.startsWith("remaster") || w === "explicit" || w === "bonus";
  // "Album" alone is a title word; it names an edition only as "Album Version".
  const namesEdition = words.some(isEditionWord) || (words.includes("album") && words.includes("version"));
  return namesEdition && words.every(w => isEditionWord(w) || /^[0-9]+$/.test(w) || EDITION_FILLER.has(w));
}

/** The backend's loose title identity: case and accents folded, edition-only
 *  tags dropped — `(2010 Remaster)`, `[Explicit]`, and dashed suffixes like
 *  `- 2020 Digital Remaster` (en and em dashes too, peeled from the right while
 *  each is edition-only) — a standalone `&` read as "and", then only letters
 *  and digits kept. Empty when nothing alphanumeric is left. */
export function looseTitleKey(s: string): string {
  let t = normalizeForMatch(s).replace(/ – /g, " - ").replace(/ — /g, " - ");
  t = t.replace(BRACKET_GROUP, (whole, round?: string, square?: string) =>
    isEditionOnly(round ?? square ?? "") ? "" : whole);
  for (let i = t.lastIndexOf(" - "); i >= 0 && isEditionOnly(t.slice(i + 3)); i = t.lastIndexOf(" - ")) {
    t = t.slice(0, i);
  }
  return t.replace(/ & /g, " and ").replace(NOT_ALNUM, "");
}

/** A readable title (or album name) with its edition-only tags removed, case
 *  and spelling kept: "Abbey Road - 2019 Remaster" → "Abbey Road", "Song
 *  (Remastered 2009) [Explicit]" → "Song", "Song - Live" unchanged. Same rule as
 *  `looseTitleKey`, for text sent to a lookup. Falls back to the input when
 *  nothing would be left. */
export function stripEditionTags(s: string): string;
export function stripEditionTags(s: string | null | undefined): string | null | undefined;
export function stripEditionTags(s: string | null | undefined): string | null | undefined {
  if (!s) return s;
  let t = s.replace(BRACKET_GROUP, (whole, round?: string, square?: string) =>
    isEditionOnly(round ?? square ?? "") ? "" : whole);
  for (;;) {
    const m = /\s+[-–—]\s+([^-–—]+)$/.exec(t);
    if (!m || !isEditionOnly(m[1])) break;
    t = t.slice(0, m.index);
  }
  t = t.replace(/\s{2,}/g, " ").trim();
  return t || s;
}
