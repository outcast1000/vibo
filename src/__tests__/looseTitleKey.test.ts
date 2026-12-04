import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isEditionOnly, looseTitleKey, stripEditionTags } from "../utils/normalize";

// The fixture Rust's `test_loose_title_key_matches_the_shared_fixture` pins
// `db::loose_title_key` against. Rust is the source of truth: if this fails,
// fix the TS port, never the expected key.
const fixture = JSON.parse(
  readFileSync(join(__dirname, "../../src-tauri/tests/fixtures/loose-title-key.json"), "utf8"),
) as { cases: Array<{ title: string; key: string }> };

describe("looseTitleKey (shared with Rust)", () => {
  it("has cases", () => {
    expect(fixture.cases.length).toBeGreaterThan(0);
  });

  it.each(fixture.cases)("$title → $key", ({ title, key }) => {
    expect(looseTitleKey(title)).toBe(key);
  });
});

describe("isEditionOnly", () => {
  it("accepts remaster / explicit / bonus / album-version tags with years and filler", () => {
    for (const tag of ["Remastered 2009", "2020 Digital Remaster", "Explicit", "Bonus Track", "Album Version", "Re-Mastered"]) {
      expect(isEditionOnly(tag), tag).toBe(true);
    }
  });

  it("refuses anything naming another recording, and a lone title word", () => {
    for (const tag of ["Live", "Remix", "Mono", "Demo", "Live / 2007 Remaster", "Album", "Deluxe Edition", "2009"]) {
      expect(isEditionOnly(tag), tag).toBe(false);
    }
  });
});

describe("stripEditionTags", () => {
  it("drops edition-only suffixes and brackets, keeping the spelling", () => {
    expect(stripEditionTags("Song Title - Remastered 2024")).toBe("Song Title");
    expect(stripEditionTags("Song Title – 2011 Remaster")).toBe("Song Title");
    expect(stripEditionTags("Song - REMASTERED")).toBe("Song");
    expect(stripEditionTags("Song (Remastered 2009) [Explicit]")).toBe("Song");
    expect(stripEditionTags("Song - 2009 Remaster - Explicit")).toBe("Song");
    expect(stripEditionTags("Abbey Road - 2019 Remaster")).toBe("Abbey Road");
    expect(stripEditionTags("Abbey Road (Remastered)")).toBe("Abbey Road");
  });

  it("leaves a tag that names a different recording or an edition of the album", () => {
    expect(stripEditionTags("Song Title")).toBe("Song Title");
    expect(stripEditionTags("Song - Live Version")).toBe("Song - Live Version");
    expect(stripEditionTags("Song - Live / 2007 Remaster")).toBe("Song - Live / 2007 Remaster");
    expect(stripEditionTags("Song (Live)")).toBe("Song (Live)");
    expect(stripEditionTags("OK Computer - Deluxe Edition")).toBe("OK Computer - Deluxe Edition");
  });

  it("agrees with looseTitleKey on what it keeps", () => {
    for (const { title, key } of fixture.cases) {
      if (key) expect(looseTitleKey(stripEditionTags(title)), title).toBe(key);
    }
  });

  it("passes empty values through and never returns nothing", () => {
    expect(stripEditionTags(null)).toBeNull();
    expect(stripEditionTags(undefined)).toBeUndefined();
    expect(stripEditionTags("")).toBe("");
    expect(stripEditionTags("[Explicit]")).toBe("[Explicit]");
  });
});
