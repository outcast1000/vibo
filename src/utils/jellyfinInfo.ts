// The built-in `core:jellyfin` information provider: the track page of a
// Jellyfin video shows what the server knows about it — plot, cast and crew,
// details, a rating line. One backend lookup (`jellyfin_item_info`) feeds all
// four types; this module turns its answer into each type's value. Pure, so
// the mapping is tested without a server (`__tests__/jellyfinInfo.test.ts`).

import type { InfoFetchResult } from "../types/informationTypes";

/** The provider row's key, seeded by `ensure_builtin_rows` (db/mod.rs). */
export const CORE_JELLYFIN_PROVIDER = "core:jellyfin";

export const JELLYFIN_INFO_TYPES = ["jellyfin_plot", "jellyfin_cast", "jellyfin_details", "jellyfin_rating"] as const;

/** Types that belong to one source: they mean nothing for a track from
 *  anywhere else, so the page leaves the tab out when nothing answered,
 *  rather than showing it dimmed on every song. */
export const SOURCE_ONLY_INFO_TYPES: ReadonlySet<string> = new Set(JELLYFIN_INFO_TYPES);

/** Mirrors the Rust `jellyfin::ItemInfo` (camelCase over IPC). */
export interface JellyfinItemInfo {
  overview: string | null;
  tagline: string | null;
  people: Array<{ name: string; role: string; kind: string }>;
  studios: string[];
  communityRating: number | null;
  criticRating: number | null;
  officialRating: string | null;
  premiereDate: string | null;
  imdbId: string | null;
  tmdbId: string | null;
}

/** For the rich-text renderer, which takes sanitized HTML. */
function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** "Director", "Writer" … as a credit line; Jellyfin's kinds are English words. */
const CREW_LABELS: Record<string, string> = {
  Director: "Director",
  Writer: "Writer",
  Producer: "Producer",
  Composer: "Composer",
  Conductor: "Conductor",
  Lyricist: "Lyricist",
  GuestStar: "Guest star",
};

/** "1995-12-15" → "15 Dec 1995", in the user's locale. */
function formatDate(iso: string): string {
  const d = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" });
}

/** Names of one credit kind, in credit order. */
function namesOf(info: JellyfinItemInfo, kind: string): string[] {
  return info.people.filter((p) => p.kind === kind).map((p) => p.name);
}

/**
 * The value one Jellyfin type shows, or `not_found` when the server has
 * nothing for it (so the tab is left out — see `SOURCE_ONLY_INFO_TYPES`).
 */
export function jellyfinInfoValue(typeId: string, info: JellyfinItemInfo | null): InfoFetchResult {
  if (!info) return { status: "not_found" };
  switch (typeId) {
    case "jellyfin_plot": {
      if (!info.overview && !info.tagline) return { status: "not_found" };
      const parts: string[] = [];
      if (info.tagline) parts.push(`<p><em>${escapeHtml(info.tagline)}</em></p>`);
      if (info.overview) {
        for (const para of info.overview.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean)) {
          parts.push(`<p>${escapeHtml(para)}</p>`);
        }
      }
      return { status: "ok", value: { summary: parts.join("") } };
    }
    case "jellyfin_cast": {
      if (info.people.length === 0) return { status: "not_found" };
      // Actors first (by billing), then the crew.
      const actors = info.people.filter((p) => p.kind === "Actor");
      const crew = info.people.filter((p) => p.kind !== "Actor");
      const items = [
        ...actors.map((p) => ({ name: p.name, subtitle: p.role ? `as ${p.role}` : "Actor" })),
        ...crew.map((p) => ({ name: p.name, subtitle: CREW_LABELS[p.kind] ?? p.kind })),
      ];
      return { status: "ok", value: { items } };
    }
    case "jellyfin_details": {
      const items: Array<{ key: string; value: string }> = [];
      const add = (key: string, value: string | null | undefined) => {
        if (value) items.push({ key, value });
      };
      add("Directed by", namesOf(info, "Director").join(", "));
      add("Written by", namesOf(info, "Writer").join(", "));
      add("Studio", info.studios.join(", "));
      add("Released", info.premiereDate ? formatDate(info.premiereDate) : null);
      add("Age rating", info.officialRating);
      add("Community rating", info.communityRating != null ? `${info.communityRating.toFixed(1)} / 10` : null);
      add("Critic rating", info.criticRating != null ? `${Math.round(info.criticRating)}%` : null);
      add("IMDb", info.imdbId);
      add("TMDb", info.tmdbId);
      return items.length ? { status: "ok", value: { items } } : { status: "not_found" };
    }
    case "jellyfin_rating": {
      const items: Array<{ label: string; value: string }> = [];
      if (info.communityRating != null) items.push({ value: `★ ${info.communityRating.toFixed(1)}`, label: "" });
      if (info.officialRating) items.push({ value: info.officialRating, label: "" });
      return items.length ? { status: "ok", value: { items } } : { status: "not_found" };
    }
    default:
      return { status: "not_found" };
  }
}
