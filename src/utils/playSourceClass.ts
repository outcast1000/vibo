/**
 * The `play` telemetry event's `source`. Pure and kept out of `telemetry.ts`,
 * which most hook tests mock wholesale.
 */

/** The play-context sources the app itself sets (`PlaylistContext.source`). */
const PLAY_SOURCES = new Set([
  "album", "artist", "tag", "playlist", "radio", "mixtape", "queue", "track", "control-api", "continuity",
]);

/**
 * One of the app's own context sources, `none` without one, else `other`. A
 * plugin's play context carries a source string the plugin wrote — it could be
 * a playlist's name — so it is never sent as is.
 */
export function playSourceClass(source: string | null | undefined): string {
  if (!source) return "none";
  return PLAY_SOURCES.has(source) ? source : "other";
}
