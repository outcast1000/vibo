import { describe, it, expect } from "vitest";
import { pluginShelfDefaults, shelfPresentation, SHELF_DESCRIPTION_MAX } from "../utils/homeShelfDefaults";
import {
  BUILTIN_SHELF_DESCRIPTORS,
  findMissingRenderedShelfKeys,
  findUnattemptedShelfKeys,
  homeShelfRoster,
  isShelfVisible,
} from "../hooks/useHome";

const shelf = (shelfId: string, extra: { defaultVisible?: boolean; description?: string } = {}) => ({
  pluginId: "live-radio",
  shelfId,
  title: shelfId,
  displayKind: "playlist-cards" as const,
  ...extra,
});

describe("a plugin shelf's default on/off", () => {
  const defaults = pluginShelfDefaults([shelf("favorites"), shelf("suggested", { defaultVisible: false })]);

  it("is on when the plugin says nothing", () => {
    expect(isShelfVisible("live-radio:favorites", {}, defaults)).toBe(true);
  });

  it("follows the plugin's defaultVisible for a user who never chose", () => {
    expect(isShelfVisible("live-radio:suggested", {}, defaults)).toBe(false);
  });

  it("never outranks the user's own choice", () => {
    expect(isShelfVisible("live-radio:suggested", { "live-radio:suggested": true }, defaults)).toBe(true);
    const on = pluginShelfDefaults([shelf("favorites", { defaultVisible: true })]);
    expect(isShelfVisible("live-radio:favorites", { "live-radio:favorites": false }, on)).toBe(false);
  });

  it("can't change a built-in shelf's default", () => {
    const builtIn = BUILTIN_SHELF_DESCRIPTORS.find((d) => !d.defaultVisible)!;
    expect(isShelfVisible(builtIn.id, {}, { [builtIn.id]: true })).toBe(false);
  });

  it("is what decides which plugin shelves get fetched", () => {
    const shelves = [shelf("favorites"), shelf("suggested", { defaultVisible: false })];
    expect(findUnattemptedShelfKeys(shelves, {}, new Set())).toEqual(["live-radio:favorites"]);
    expect(findMissingRenderedShelfKeys(shelves, {}, new Set())).toEqual(["live-radio:favorites"]);
    expect(findUnattemptedShelfKeys(shelves, { "live-radio:suggested": true }, new Set()))
      .toEqual(["live-radio:favorites", "live-radio:suggested"]);
  });

  it("shows in the roster the control API reads, with the description", () => {
    const rows = homeShelfRoster(
      [shelf("favorites"), shelf("suggested", { defaultVisible: false, description: "Stations picked for you." })],
      {}, null,
    );
    const suggested = rows.find((r) => r.key === "live-radio:suggested")!;
    expect(suggested.shown).toBe(false);
    expect(suggested.description).toBe("Stations picked for you.");
    expect(rows.find((r) => r.key === "live-radio:favorites")!.shown).toBe(true);
  });
});

describe("shelfPresentation", () => {
  it("keeps only a real boolean and a non-empty line", () => {
    expect(shelfPresentation({})).toEqual({});
    expect(shelfPresentation({ defaultVisible: "false", description: "   " })).toEqual({});
    expect(shelfPresentation({ defaultVisible: false, description: " Picked\n for  you " }))
      .toEqual({ defaultVisible: false, description: "Picked for you" });
  });

  it("cuts a long description", () => {
    expect(shelfPresentation({ description: "x".repeat(500) }).description).toHaveLength(SHELF_DESCRIPTION_MAX);
  });
});
