import { describe, it, expect } from "vitest";
import { jellyfinInfoValue, SOURCE_ONLY_INFO_TYPES, JELLYFIN_INFO_TYPES, type JellyfinItemInfo } from "../utils/jellyfinInfo";

const heat: JellyfinItemInfo = {
  overview: "A cop hunts a thief.\n\nIn Los Angeles.",
  tagline: "A <Los Angeles> crime saga",
  people: [
    { name: "Al Pacino", role: "Vincent Hanna", kind: "Actor" },
    { name: "Michael Mann", role: "", kind: "Director" },
    { name: "Robert De Niro", role: "", kind: "Actor" },
    { name: "Michael Mann", role: "", kind: "Writer" },
  ],
  studios: ["Warner Bros.", "Regency"],
  communityRating: 8.3,
  criticRating: 88,
  officialRating: "R",
  premiereDate: "1995-12-15",
  imdbId: "tt0113277",
  tmdbId: "949",
};

const empty: JellyfinItemInfo = {
  overview: null, tagline: null, people: [], studios: [], communityRating: null, criticRating: null,
  officialRating: null, premiereDate: null, imdbId: null, tmdbId: null,
};

describe("jellyfinInfoValue", () => {
  it("renders the plot as escaped paragraphs under the tagline", () => {
    const r = jellyfinInfoValue("jellyfin_plot", heat);
    expect(r).toEqual({
      status: "ok",
      value: { summary: "<p><em>A &lt;Los Angeles&gt; crime saga</em></p><p>A cop hunts a thief.</p><p>In Los Angeles.</p>" },
    });
  });

  it("lists actors with their roles before the crew", () => {
    const r = jellyfinInfoValue("jellyfin_cast", heat);
    expect(r.status).toBe("ok");
    const items = (r as unknown as { value: { items: Array<{ name: string; subtitle: string }> } }).value.items;
    expect(items.map((i) => `${i.name}: ${i.subtitle}`)).toEqual([
      "Al Pacino: as Vincent Hanna",
      "Robert De Niro: Actor",
      "Michael Mann: Director",
      "Michael Mann: Writer",
    ]);
  });

  it("collects the details that exist, in a fixed order", () => {
    const r = jellyfinInfoValue("jellyfin_details", heat) as unknown as { value: { items: Array<{ key: string; value: string }> } };
    expect(r.value.items.map((i) => i.key)).toEqual([
      "Directed by", "Written by", "Studio", "Released", "Age rating", "Community rating", "Critic rating", "IMDb", "TMDb",
    ]);
    expect(r.value.items.find((i) => i.key === "Community rating")?.value).toBe("8.3 / 10");
    expect(r.value.items.find((i) => i.key === "Studio")?.value).toBe("Warner Bros., Regency");
  });

  it("puts the community and age rating on the title line", () => {
    expect(jellyfinInfoValue("jellyfin_rating", heat)).toEqual({
      status: "ok",
      value: { items: [{ value: "★ 8.3", label: "" }, { value: "R", label: "" }] },
    });
  });

  it("answers not_found for anything the server has nothing for, so the tab is left out", () => {
    for (const type of JELLYFIN_INFO_TYPES) {
      expect(jellyfinInfoValue(type, empty)).toEqual({ status: "not_found" });
      expect(jellyfinInfoValue(type, null)).toEqual({ status: "not_found" });
      expect(SOURCE_ONLY_INFO_TYPES.has(type)).toBe(true);
    }
    expect(jellyfinInfoValue("lyrics", heat)).toEqual({ status: "not_found" });
  });
});
