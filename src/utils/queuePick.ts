import type { QueueTrack } from "../types";

// Why a queue entry was picked for the user — by radio or by auto-continue.
// Shown as one line in the queue row's details tooltip. Session-only: the
// main playlist's manifest lists its fields explicitly, so this never reaches
// disk, and a restored queue simply has none.

/** Radio's pools — mirrors `RadioPick` in `src-tauri/src/models.rs`. */
export type RadioPickKind =
  | "seed"
  | "same_artist"
  | "shared_tag"
  | "similar_artist"
  | "similar_title"
  | "any_video";

/** Auto-continue's answers: `get_auto_continue_track`'s strategy names, plus
 *  a plugin's suggestion. */
export type AutoContinuePickKind = "random" | "same_artist" | "same_tag" | "most_played" | "liked" | "plugin";

export type QueuePick =
  | { via: "radio"; kind: RadioPickKind }
  /** `kind` is what actually answered — a "same tag" roll that found nothing
   *  and fell back to random says random. `plugin` names the plugin. */
  | { via: "auto-continue"; kind: AutoContinuePickKind; plugin?: string };

const RADIO_LABELS: Record<RadioPickKind, string> = {
  seed: "Radio · the song it started from",
  same_artist: "Radio · same artist",
  shared_tag: "Radio · shares a tag",
  similar_artist: "Radio · similar artist",
  similar_title: "Radio · similar title",
  any_video: "Radio · any video",
};

const AUTO_CONTINUE_LABELS: Record<Exclude<AutoContinuePickKind, "plugin">, string> = {
  random: "Auto-continue · random",
  same_artist: "Auto-continue · same artist",
  same_tag: "Auto-continue · shares a tag",
  most_played: "Auto-continue · one of your most played",
  liked: "Auto-continue · a song you liked",
};

/** The details line for a pick, or null when the entry has none (a radio
 *  pick from an older backend with an unknown kind included). */
export function describeQueuePick(pick: QueuePick | null | undefined): string | null {
  if (!pick) return null;
  if (pick.via === "radio") return RADIO_LABELS[pick.kind] ?? null;
  if (pick.kind === "plugin") return pick.plugin ? `Auto-continue · suggested by ${pick.plugin}` : "Auto-continue · suggested by a plugin";
  return AUTO_CONTINUE_LABELS[pick.kind] ?? null;
}

/** Attach radio picks to a station's tracks, index by index. A missing pick
 *  (an older backend without `picks`) leaves the entry unlabelled. */
export function withRadioPicks(tracks: QueueTrack[], picks: RadioPickKind[] | undefined): QueueTrack[] {
  return tracks.map((t, i) => {
    const kind = picks?.[i];
    return kind ? { ...t, pick: { via: "radio", kind } } : t;
  });
}
